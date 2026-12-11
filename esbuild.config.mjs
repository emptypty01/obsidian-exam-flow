import { build } from 'esbuild';

const isDev = process.argv.includes('--dev') || process.env.EXAMFLOW_DEV === '1';

await build({
    entryPoints: ['src/main.ts'],
    bundle: true,
    external: ['obsidian'],
    format: 'cjs',
    target: 'es2022',
    outfile: 'main.js',
    minify: !isDev,
    sourcemap: isDev,
    logLevel: 'info',
});
