import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const rootDir = resolve(import.meta.dirname, '..');
const targetDir = process.argv[2]
    ? resolve(process.argv[2])
    : 'D:\\Obsidian\\Notes-LiveSync\\.obsidian\\plugins\\ExamFlow';

const runtimeFiles = [
    'main.js',
    'manifest.json',
    'styles.css',
    'README.md',
    'THIRD_PARTY_NOTICES.md',
    'pdf.mjs',
    'pdf.worker.mjs',
    'LICENSE-preact.txt',
    'LICENSE-zod.txt',
];

// 仅保留中英文考试资料相关的 CMap（简体/繁体/Unicode/Identity），剔除冷门韩/日/其他编码 CMap 以减轻多端同步体积。
const keptCmapPattern = /^(Adobe-GB1|Adobe-CNS1|UniGB|UniCNS|GB|GBK|GBpc|B5|ETen|HKscs|CNS|Identity|UTF)/i;

function dirStats(dirPath) {
    if (!existsSync(dirPath)) return { files: 0, bytes: 0 };
    let files = 0;
    let bytes = 0;
    for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
        const full = join(dirPath, entry.name);
        if (entry.isDirectory()) {
            const sub = dirStats(full);
            files += sub.files;
            bytes += sub.bytes;
        } else {
            files += 1;
            bytes += statSync(full).size;
        }
    }
    return { files, bytes };
}

mkdirSync(targetDir, { recursive: true });

// 移除开发期 sourcemap，避免 2MB 无用文件同步进知识库。
const staleMap = join(targetDir, 'main.js.map');
if (existsSync(staleMap)) rmSync(staleMap, { force: true });

for (const fileName of runtimeFiles) {
    const src = join(rootDir, fileName);
    if (existsSync(src)) cpSync(src, join(targetDir, fileName), { force: true });
}

// 精准部署 pdf-resources（保留 standard_fonts、wasm、LICENSE 与中英文 CMap）。
const srcPdfRes = join(rootDir, 'pdf-resources');
const dstPdfRes = join(targetDir, 'pdf-resources');
if (existsSync(srcPdfRes)) {
    if (existsSync(dstPdfRes)) rmSync(dstPdfRes, { recursive: true, force: true });
    mkdirSync(dstPdfRes, { recursive: true });

    for (const entry of readdirSync(srcPdfRes, { withFileTypes: true })) {
        const srcEntry = join(srcPdfRes, entry.name);
        const dstEntry = join(dstPdfRes, entry.name);
        if (entry.isDirectory() && entry.name === 'cmaps') {
            mkdirSync(dstEntry, { recursive: true });
            for (const cmapFile of readdirSync(srcEntry)) {
                if (keptCmapPattern.test(cmapFile)) {
                    cpSync(join(srcEntry, cmapFile), join(dstEntry, cmapFile), { force: true });
                }
            }
        } else {
            cpSync(srcEntry, dstEntry, { recursive: true, force: true });
        }
    }
}

const stats = dirStats(targetDir);
console.log(`Deployed ExamFlow to ${targetDir}: ${stats.files} files, ${(stats.bytes / 1024 / 1024).toFixed(2)} MB`);
