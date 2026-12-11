import { expect, test } from 'vitest';
import { Repository } from '../src/data/repository';
import { Storage } from '../src/data/storage';
import { memoryAdapter } from './fixtures/memory';
import { newQuestion } from '../src/seed';
import { meta } from '../src/core';
import { ExamService } from '../src/services';
import { inspectStorage, pruneBackups, removeOrphanFiles } from '../src/data/maintenance';
import { writeBackup } from '../src/data/backup';
import { buildCorePaper } from '../src/domain/core-paper';
import { startAttempt } from '../src/domain/attempt';
import type { Question } from '../src/types/domain';

test('批量导入题目一次性事务提交，仅生成 1 份增量快照而非每题一份', async () => {
    const adapter = memoryAdapter();
    const repo = new Repository(new Storage(adapter, 'batch-test'), 'ExamFlow');
    repo.backupRetention.maxBankSnapshots = 20;
    await repo.load();

    // 先清理初始化阶段可能生成的快照，便于精确统计本次批量导入的备份次数。
    await pruneBackups(repo, { clearBankSnapshots: true });

    const examId = repo.exams[0]!.id;
    const batchQuestions: Question[] = Array.from({ length: 12 }, (_, idx) => ({
        ...newQuestion(),
        ...meta('q'),
        examId,
        subjectId: 'subj_comprehensive',
        stem: `批量导入事务测试题目编号 ${idx + 1}：分布式一致性协议特性分析`,
        source: { type: 'real_exam', nature: 'official', examYear: 2026, examSession: '上', questionNo: String(idx + 1) },
    }));

    const result = await repo.importQuestions({ schemaVersion: 1, questions: batchQuestions }, true);
    expect(result).toEqual({ added: 12, skipped: 0 });

    const snapshots = await repo.storage.listFolders(repo.path('_backup/banks'));
    expect(snapshots).toHaveLength(1);

    // 验证快照中仅记录变更分片与索引，且不含未变更科目分片。
    const snapshotJson = await repo.storage.readJson<{ changedFiles: string[]; files: Record<string, string | null> }>(`${snapshots[0]}/original.json`);
    expect(snapshotJson?.changedFiles).toContain('ExamFlow/banks/2026上-综合知识.json');

    // 重载验证全部 12 题持久化完整。
    const reloaded = new Repository(new Storage(adapter, 'batch-reload'), 'ExamFlow');
    await reloaded.load();
    expect(reloaded.questions.filter(q => q.stem.includes('批量导入事务测试题目编号'))).toHaveLength(12);
});

test('题库自动快照按保留份数自动轮转，且无变更保存跳过备份', async () => {
    const adapter = memoryAdapter();
    const repo = new Repository(new Storage(adapter, 'retention-test'), 'ExamFlow');
    repo.backupRetention.maxBankSnapshots = 3;
    await repo.load();
    await pruneBackups(repo, { clearBankSnapshots: true });

    const target = repo.questions[0]!;
    for (let round = 1; round <= 6; round++) {
        await repo.saveQuestion({ ...target, stem: `轮转测试题干第 ${round} 版` });
    }

    const snapshots = await repo.storage.listFolders(repo.path('_backup/banks'));
    expect(snapshots).toHaveLength(3);

    // 连续保存完全相同内容（无实质变更）时，不产生新快照。
    const beforeSnapshotIds = [...snapshots].sort();
    await repo.saveBank(repo.banks[0]!);
    const afterSnapshotIds = (await repo.storage.listFolders(repo.path('_backup/banks'))).sort();
    expect(afterSnapshotIds).toEqual(beforeSnapshotIds);
});

test('存储体检精确识别孤立图片，不误删题库或笔记仍在引用的图片', async () => {
    const adapter = memoryAdapter();
    const repo = new Repository(new Storage(adapter, 'maint-test'), 'ExamFlow');
    await repo.load();

    const usedInBank = 'ExamFlow/files/2026上/used-bank.webp';
    const usedInNote = 'ExamFlow/files/2026上/used-note.webp';
    const orphanImg = 'ExamFlow/files/2026上/orphan.png';
    await adapter.write(usedInBank, 'bank-image-bytes');
    await adapter.write(usedInNote, 'note-image-bytes');
    await adapter.write(orphanImg, 'orphan-image-bytes-longer');
    await adapter.write('Notes/易错/架构笔记.md', `参考图 ![[${usedInNote}]]`);

    await repo.saveQuestion({
        ...repo.questions[0]!,
        stem: `${repo.questions[0]!.stem}\n![[${usedInBank}]]`,
    });

    const report = await inspectStorage(repo, 'Notes/易错');
    expect(report.orphanAttachments.map(item => item.path)).toEqual([orphanImg]);
    expect(report.orphanBytes).toBe('orphan-image-bytes-longer'.length);

    // 尝试删除包含在用图片与孤立图片的路径列表：在用图片必须被跳过，仅删除孤立图片。
    const cleanup = await removeOrphanFiles(repo, [usedInBank, usedInNote, orphanImg], 'Notes/易错');
    expect(cleanup.removed).toEqual([orphanImg]);
    expect(cleanup.skipped).toEqual([usedInBank, usedInNote]);
    expect(await adapter.exists(usedInBank)).toBe(true);
    expect(await adapter.exists(usedInNote)).toBe(true);
    expect(await adapter.exists(orphanImg)).toBe(false);
});

test('手动备份与删除试卷备份均支持自动轮转保留上限', async () => {
    const adapter = memoryAdapter();
    const repo = new Repository(new Storage(adapter, 'backup-cap'), 'ExamFlow');
    repo.backupRetention = { maxBankSnapshots: 5, maxDeletedPaperBackups: 2, maxManualBackups: 2 };
    await repo.load();

    for (let i = 0; i < 4; i++) {
        await writeBackup(repo);
    }
    const manualFolders = (await repo.storage.listFolders(repo.path('_backup'))).filter(f => /^\d{4}-\d{2}-\d{2}T/.test(f.split('/').at(-1)!));
    expect(manualFolders.length).toBeLessThanOrEqual(2);

    const exam = repo.exams[0]!;
    const realQuestion: Question = {
        ...newQuestion(),
        ...meta('q'),
        examId: exam.id,
        subjectId: 'subj_comprehensive',
        stem: '备份轮转测试真题：高可用架构设计原则',
        reviewStatus: 'approved',
        source: { type: 'real_exam', nature: 'official', examYear: 2026, examSession: '上', questionNo: '1' },
    };
    await repo.saveQuestion(realQuestion);
    for (let i = 0; i < 3; i++) {
        const paper = buildCorePaper({
            examId: exam.id,
            subjectIds: ['subj_comprehensive'],
            mode: 'real',
            questionCounts: { single_choice: 1 },
            durationMinutes: 10,
            excludeRecentPapers: 0,
            allowRepeatWithinPaper: false,
        }, exam, repo.questions);
        await repo.savePaper(paper);
        await repo.deletePaper(paper.id);
    }
    const deletedPaperFolders = await repo.storage.listFolders(repo.path('_backup/deleted-papers'));
    expect(deletedPaperFolders.length).toBeLessThanOrEqual(2);
});

test('checkDeadline 无超时答卷返回 false 且不触发多余 notify', async () => {
    const adapter = memoryAdapter();
    const repo = new Repository(new Storage(adapter, 'deadline-test'), 'ExamFlow');
    await repo.load();
    let notifyCount = 0;
    const service = new ExamService(repo, () => { notifyCount++; }, error => { throw error; });

    expect(await service.checkDeadline()).toBe(false);
    expect(notifyCount).toBe(0);

    const exam = repo.exams[0]!;
    const realQuestion: Question = {
        ...newQuestion(),
        ...meta('q'),
        examId: exam.id,
        subjectId: 'subj_comprehensive',
        stem: '超时检查测试真题：CAP 定理权衡',
        reviewStatus: 'approved',
        source: { type: 'real_exam', nature: 'official', examYear: 2026, examSession: '上', questionNo: '2' },
    };
    await repo.saveQuestion(realQuestion);
    const paper = buildCorePaper({
        examId: exam.id,
        subjectIds: ['subj_comprehensive'],
        mode: 'real',
        questionCounts: { single_choice: 1 },
        durationMinutes: 1,
        excludeRecentPapers: 0,
        allowRepeatWithinPaper: false,
    }, exam, repo.questions);
    await repo.savePaper(paper);

    const expired = startAttempt(paper, [], new Date(Date.now() - 120_000));
    await repo.saveAttempt(expired);

    expect(await service.checkDeadline()).toBe(true);
    expect(notifyCount).toBeGreaterThan(0);
});
