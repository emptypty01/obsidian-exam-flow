import {build} from 'esbuild';
import {chromium,expect} from '@playwright/test';
import {createServer} from 'node:http';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
const output=process.env.EXAMFLOW_TEST_OUTPUT??'D:/plan&exec&test/20261030-ExamFlow-题目图片支持/log/browser';await mkdir(output,{recursive:true});
const bundle=await build({entryPoints:['tests/browser/core-harness.tsx'],bundle:true,write:false,format:'iife',target:'es2022',alias:{obsidian:resolve('tests/browser/obsidian-mock.ts')}});
const css=await readFile('styles.css','utf8');
const png=await readFile('tests/fixtures/question-image.png');
const server=createServer((req,res)=>{if(req.url.startsWith('/asset')){res.setHeader('Content-Type','image/png');res.end(png);return;}res.setHeader('Content-Type','text/html;charset=utf-8');res.end(`<meta charset="utf-8"><style>body{font:16px system-ui}${css}</style><div id="app"></div><script>${bundle.outputFiles[0].text.replaceAll('</script>','<\\/script>')}</script>`);});await new Promise(r=>server.listen(0,'127.0.0.1',r));
const browser=await chromium.launch({channel:'msedge',headless:true}),page=await browser.newPage({viewport:{width:420,height:850}});const errors=[];page.on('pageerror',e=>errors.push(e.message));
try{
 await page.goto(`http://127.0.0.1:${server.address().port}`);await page.waitForFunction(()=>window.testPlugin);
 await page.evaluate(async()=>{
  const p=window.testPlugin,listeners=new Set();p.app.vault={};p.app.workspace={};p.app.vault.getAbstractFileByPath=path=>path==='91@附件/test.png'?{path,extension:'png'}:null;p.app.vault.getResourcePath=()=>'/asset.png';p.app.vault.on=(_event,fn)=>{const ref={fn};listeners.add(ref);return ref;};p.app.vault.offref=ref=>listeners.delete(ref);p.app.workspace.openLinkText=async path=>{window.openedImage=path;};
  const q=p.repo.questions[0];await p.repo.saveQuestion({...q,stem:'题干前\n![[91@附件/test.png|320]]\n题干后 {{1}}',options:q.options.map((o,i)=>i?o:{...o,text:'![选项图](91@附件/test.png)'}),explanation:'解析 ![[91@附件/missing.png]]'});p.notify();window.imageListenerCount=()=>listeners.size;
 });
 await page.getByText('查看题目图片',{exact:true}).click();await expect(page.locator('.ef-bank-question').first().locator('img')).toHaveCount(2);
 await expect.poll(()=>page.locator('.ef-bank-question img').first().evaluate(el=>el.naturalWidth)).toBe(321);
 await page.getByRole('link',{name:'打开原图：test.png'}).first().click();await expect.poll(()=>page.evaluate(()=>window.openedImage)).toBe('91@附件/test.png');
 await page.getByRole('button',{name:'编辑',exact:true}).first().click();await page.getByText('预览题干与选项',{exact:true}).click();await expect(page.locator('.ef-content-preview img')).toHaveCount(2);
 await page.screenshot({path:output+'/mobile-preview.png',fullPage:true});
 await page.getByRole('region',{name:'题目编辑'}).getByRole('button',{name:'取消',exact:true}).click();
 await page.evaluate(async()=>{const p=window.testPlugin;const paper=await p.generateExamPaper({examId:p.activeExam.id,subjectIds:[p.activeExam.subjects[0].id],mode:'real',questionCounts:{single_choice:1},durationMinutes:10,excludeRecentPapers:0,allowRepeatWithinPaper:false,examYears:[2026],examSessions:['上']});paper.id+="_images";paper.items[0].snapshot=structuredClone(p.repo.questions[0]);paper.items[0].questionId=paper.items[0].snapshot.id;await p.repo.savePaper(paper);await p.service.begin(paper);p.route='exam';p.notify();});
 await expect(page.locator('.ef-exam img')).toHaveCount(2);await page.screenshot({path:output+'/exam.png',fullPage:true});
 if(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth))throw new Error('移动端图片溢出');
 await page.evaluate(async()=>{const p=window.testPlugin;await p.service.finish();p.route='report';p.notify();});
 await expect(page.locator('article img')).toHaveCount(2);await expect(page.getByText('图片无法显示：91@附件/missing.png',{exact:true})).toBeVisible();
 await page.locator('nav').getByRole('button',{name:'错题',exact:true}).click();await page.getByRole('button',{name:'查看详情',exact:true}).click();await expect(page.locator('article img')).toHaveCount(2);
 if(errors.length)throw new Error(errors.join('\n'));await writeFile(output+'/report.json',JSON.stringify({passed:true,checks:['题库图片','编辑预览','答题题干和选项','报告和缺图提示','打开原图','移动端不溢出','错题图像']},null,2));
}finally{await browser.close();await new Promise(r=>server.close(r));}
