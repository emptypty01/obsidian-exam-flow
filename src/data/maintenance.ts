import type {Repository} from './repository';
import {safePath, type Storage} from './storage';
import {contentParts} from '../ui/image-content';

export interface StorageSectionStat {
    name: string;
    fileCount: number;
    bytes: number;
}

export interface OrphanAttachment {
    path: string;
    bytes: number;
}

export interface StorageInspectionReport {
    sections: StorageSectionStat[];
    totalFiles: number;
    totalBytes: number;
    bankSnapshotCount: number;
    deletedPaperBackupCount: number;
    manualBackupCount: number;
    orphanAttachments: OrphanAttachment[];
    orphanBytes: number;
}

export interface PruneBackupOptions {
    clearBankSnapshots?: boolean;
    keepBankSnapshots?: number;
    clearDeletedPapers?: boolean;
    keepDeletedPapers?: number;
    keepManualBackups?: number;
}

async function walkFiles(storage: Storage, dirPath: string): Promise<string[]> {
    if (!await storage.adapter.exists(dirPath)) return [];
    const listed = await storage.adapter.list(dirPath);
    const result = [...listed.files];
    for (const subFolder of listed.folders) {
        result.push(...await walkFiles(storage, subFolder));
    }
    return result;
}

async function fileSizeBytes(storage: Storage, filePath: string): Promise<number> {
    if (storage.adapter.stat) {
        try {
            const info = await storage.adapter.stat(filePath);
            if (info && typeof info.size === 'number') return info.size;
        } catch {
            // 忽略单文件 stat 异常，回退按文本读取估算。
        }
    }
    try {
        const text = await storage.adapter.read(filePath);
        return text.length;
    } catch {
        return 0;
    }
}

function collectImagePathsFromText(text: string | undefined, target: Set<string>): void {
    if (!text || !text.includes('!')) return;
    for (const part of contentParts(text)) {
        if (part.kind === 'image') target.add(part.path);
    }
}

function collectQuestionImagePaths(question: {
    stem: string;
    explanation?: string;
    options?: { text: string }[];
    answer: { kind: string; referenceAnswer?: string };
}, target: Set<string>): void {
    collectImagePathsFromText(question.stem, target);
    collectImagePathsFromText(question.explanation, target);
    for (const option of question.options ?? []) collectImagePathsFromText(option.text, target);
    if (question.answer.kind === 'subjective') collectImagePathsFromText(question.answer.referenceAnswer, target);
}

/** 收集所有题库、试卷、答卷、闭环草稿及知识点笔记中引用的本地图片路径。 */
export async function collectReferencedImagePaths(repo: Repository, knowledgeFolder?: string): Promise<Set<string>> {
    const referenced = new Set<string>();

    for (const question of repo.questions) collectQuestionImagePaths(question, referenced);
    for (const paper of repo.papers) {
        for (const item of paper.items) collectQuestionImagePaths(item.snapshot, referenced);
    }
    for (const attempt of repo.attempts) {
        for (const record of Object.values(attempt.answers)) {
            collectImagePathsFromText(record.note, referenced);
            collectImagePathsFromText(record.answer?.text, referenced);
        }
    }
    for (const kp of repo.knowledge) collectImagePathsFromText(kp.definition, referenced);
    for (const commit of repo.loopData?.commits ?? []) {
        for (const question of commit.questions) collectQuestionImagePaths(question, referenced);
    }

    // 扫描知识库中配置的易错知识点笔记目录，避免清理仍被复盘笔记引用的题目图片。
    if (knowledgeFolder) {
        try {
            const safeFolder = safePath(knowledgeFolder);
            const noteFiles = (await walkFiles(repo.storage, safeFolder)).filter(path => path.endsWith('.md'));
            for (const notePath of noteFiles) {
                try {
                    const text = await repo.storage.adapter.read(notePath);
                    collectImagePathsFromText(text, referenced);
                } catch { /* 单篇笔记读取失败不影响整体扫描 */ }
            }
        } catch { /* 非法目录配置忽略 */ }
    }

    return referenced;
}

/** 扫描 ExamFlow 数据目录空间占用、备份份数以及 files/ 下的孤立图片附件。 */
export async function inspectStorage(repo: Repository, knowledgeFolder?: string): Promise<StorageInspectionReport> {
    const sectionNames = ['banks', 'papers', 'attempts', 'files', '_backup', 'state', 'config', 'knowledge'] as const;
    const sections: StorageSectionStat[] = [];
    let totalFiles = 0;
    let totalBytes = 0;

    for (const name of sectionNames) {
        const files = await walkFiles(repo.storage, repo.path(name));
        let bytes = 0;
        for (const file of files) bytes += await fileSizeBytes(repo.storage, file);
        sections.push({ name, fileCount: files.length, bytes });
        totalFiles += files.length;
        totalBytes += bytes;
    }

    const bankSnapshots = (await repo.storage.listFolders(repo.path('_backup/banks'))).filter(folder => folder.split('/').at(-1)!.startsWith('migration_'));
    const deletedPapers = await repo.storage.listFolders(repo.path('_backup/deleted-papers'));
    const manualBackups = (await repo.storage.listFolders(repo.path('_backup'))).filter(folder => /^\d{4}-\d{2}-\d{2}T/.test(folder.split('/').at(-1)!));

    const referenced = await collectReferencedImagePaths(repo, knowledgeFolder);
    const attachmentFiles = await walkFiles(repo.storage, repo.path('files'));
    const orphanAttachments: OrphanAttachment[] = [];
    let orphanBytes = 0;

    for (const filePath of attachmentFiles) {
        if (!referenced.has(filePath)) {
            const bytes = await fileSizeBytes(repo.storage, filePath);
            orphanAttachments.push({ path: filePath, bytes });
            orphanBytes += bytes;
        }
    }
    orphanAttachments.sort((a, b) => b.bytes - a.bytes);

    return {
        sections,
        totalFiles,
        totalBytes,
        bankSnapshotCount: bankSnapshots.length,
        deletedPaperBackupCount: deletedPapers.length,
        manualBackupCount: manualBackups.length,
        orphanAttachments,
        orphanBytes,
    };
}

/** 按指定策略清理 _backup 下的题库自动快照、删除试卷留档或手动备份。 */
export async function pruneBackups(repo: Repository, options: PruneBackupOptions): Promise<{ removedFolders: string[] }> {
    const removedFolders: string[] = [];

    if (options.clearBankSnapshots) {
        const folders = await repo.storage.listFolders(repo.path('_backup/banks'));
        for (const folder of folders) {
            await repo.storage.removeTree(folder);
            removedFolders.push(folder);
        }
    } else if (typeof options.keepBankSnapshots === 'number' && options.keepBankSnapshots > 0) {
        const removed = await repo.storage.pruneFolders(repo.path('_backup/banks'), options.keepBankSnapshots, folder => folder.split('/').at(-1)!.startsWith('migration_'));
        removedFolders.push(...removed);
    }

    if (options.clearDeletedPapers) {
        const folders = await repo.storage.listFolders(repo.path('_backup/deleted-papers'));
        for (const folder of folders) {
            await repo.storage.removeTree(folder);
            removedFolders.push(folder);
        }
    } else if (typeof options.keepDeletedPapers === 'number' && options.keepDeletedPapers > 0) {
        const removed = await repo.storage.pruneFolders(repo.path('_backup/deleted-papers'), options.keepDeletedPapers);
        removedFolders.push(...removed);
    }

    if (typeof options.keepManualBackups === 'number' && options.keepManualBackups > 0) {
        const removed = await repo.storage.pruneFolders(repo.path('_backup'), options.keepManualBackups, folder => /^\d{4}-\d{2}-\d{2}T/.test(folder.split('/').at(-1)!));
        removedFolders.push(...removed);
    }

    return { removedFolders };
}

/** 二次核验路径位于 files/ 内且确实未被引用后，删除指定孤立附件。 */
export async function removeOrphanFiles(repo: Repository, targetPaths: string[], knowledgeFolder?: string): Promise<{ removed: string[]; skipped: string[] }> {
    const filesPrefix = `${repo.path('files')}/`;
    const referenced = await collectReferencedImagePaths(repo, knowledgeFolder);
    const removed: string[] = [];
    const skipped: string[] = [];

    for (const rawPath of targetPaths) {
        const normalized = safePath(rawPath);
        if (!normalized.startsWith(filesPrefix) || referenced.has(normalized)) {
            skipped.push(normalized);
            continue;
        }
        if (await repo.storage.adapter.exists(normalized)) {
            await repo.storage.adapter.remove(normalized);
            removed.push(normalized);
        } else {
            skipped.push(normalized);
        }
    }

    return { removed, skipped };
}
