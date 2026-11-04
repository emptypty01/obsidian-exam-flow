import {build} from 'esbuild';
import {chromium,expect} from '@playwright/test';
import {createServer} from 'node:http';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';

const output='D:/plan&exec&test/20261104-ExamFlow-功能优化/log/browser';
await mkdir(output,{recursive:true});
const bundle=await build({entryPoints:['tests/browser/learning-harness.tsx'],bundle:true,write:false,format:'iife',target:'es2022',alias:{obsidian:resolve('tests/browser/obsidian-mock.ts')}});
const css=await readFile('styles.css','utf8');
const html=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>:root{--font-interface:system-ui;--background-primary:#fff;--text-normal:#20242b;--text-muted:#57606a;--background-modifier-border:#d0d7de;--interactive-accent:#285ac5;--text-on-accent:#fff;--text-error:#b42318}*{box-sizing:border-box}body{margin:0}button,input,select,textarea{font:inherit}button{border:1px solid #bac2cf;border-radius:5px;background:#f6f8fa}.modal{position:fixed;inset:8%;z-index:10;background:white;padding:24px;border:1px solid #285ac5;overflow:auto}${css}</style><div id="app"></div><script>${bundle.outputFiles[0].text.replaceAll('</script>','<\\/script>')}</script></html>`;
const server=createServer((_req,res)=>{res.setHeader('Content-Type','text/html;charset=utf-8');res.end(html);});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const browser=await chromium.launch({channel:'msedge',headless:true}),page=await browser.newPage({viewport:{width:1280,height:900}}),errors=[],checks=[];
page.on('pageerror',e=>errors.push(e.message));
const nav=name=>page.locator('nav').getByRole('button',{name,exact:true}).click();
const confirm=()=>page.locator('.modal').getByRole('button',{name:'确认',exact:true}).click();
const idle=()=>expect(page.locator('.ef-root')).toHaveAttribute('aria-busy','false');
const noOverflow=async()=>expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
try{
    await page.goto(`http://127.0.0.1:${server.address().port}`);await page.waitForFunction(()=>window.testPlugin);
    await page.getByRole('button',{name:'查看详情',exact:true}).click();
    await expect(page.getByRole('heading',{name:'标准答案',exact:true})).toBeVisible();
    await page.getByRole('button',{name:'AI 分析',exact:true}).click();await expect(page.locator('.modal h2')).toHaveText('学习闭环数据发送授权');await confirm();await idle();
    await expect(page.getByRole('region',{name:'AI 分析结果'})).toBeVisible();
    expect(await page.evaluate(()=>window.testPlugin.learning.state.points.length)).toBe(0);
    const result=page.getByRole('region',{name:'AI 分析结果'});
    await result.getByRole('checkbox').check();await result.getByRole('button',{name:'保存到易错知识点',exact:true}).click();await idle();
    await expect(result.getByRole('button',{name:'保存到易错知识点',exact:true})).toBeDisabled();
    expect(await page.evaluate(()=>window.testPlugin.learning.state.revisions.length)).toBe(1);
    await page.evaluate(()=>{window.savedChat=window.testPlugin.provider.chat;window.testPlugin.provider.chat=async()=>{throw new Error('模拟 AI 失败');};});
    await page.getByRole('button',{name:'重新分析',exact:true}).click();await idle();await expect(page.getByRole('alert')).toContainText('模拟 AI 失败');await expect(result).toContainText('混淆了隔离级别');
    await page.evaluate(()=>{window.testPlugin.provider.chat=window.savedChat;});
    await page.getByRole('button',{name:'重新分析',exact:true}).click();await idle();expect(await page.evaluate(()=>window.testPlugin.learning.state.revisions.length)).toBe(1);
    checks.push('单题授权分析、结果保留、主动保存、重复保存禁用、重分析失败保留旧结果且不自动改笔记');

    await page.evaluate(async()=>{
        const p=window.testPlugin,basePaper=structuredClone(p.repo.papers[0]),baseAttempt=structuredClone(p.repo.attempts[0]),baseQ=basePaper.items[0].snapshot;
        for(let i=1;i<=25;i++){
            const q={...structuredClone(baseQ),id:`q_review_${i}`,stem:`历史错题 ${i}：事务读取与并发控制的约束条件是什么？`};await p.repo.saveQuestion(q);
            const paper={...structuredClone(basePaper),id:`paper_review_${i}`,title:`历史练习 ${i}`,createdAt:`2026-11-03T08:${String(i).padStart(2,'0')}:00.000Z`};paper.items[0]={...paper.items[0],questionId:q.id,snapshot:q};await p.repo.savePaper(paper);
            const a={...structuredClone(baseAttempt),id:`attempt_review_${i}`,paperId:paper.id,paperTitle:paper.title,submittedAt:paper.createdAt};
            a.answers={[q.id]:{...Object.values(a.answers)[0],questionId:q.id}};a.score.perQuestion[0].questionId=q.id;await p.repo.saveAttempt(a);
        }
        p.notify();
    });
    await expect(page.locator('.ef-wrong-row')).toHaveCount(20);await page.getByLabel('每页条数').selectOption('10');await expect(page.locator('.ef-wrong-row')).toHaveCount(10);
    await page.getByLabel('页码',{exact:true}).fill('3');await page.getByLabel('页码',{exact:true}).press('Tab');await expect(page.locator('.ef-wrong-row')).toHaveCount(6);
    await page.getByLabel('掌握状态').selectOption('all');await expect(page.getByLabel('页码',{exact:true})).toHaveValue('1');
    await page.getByLabel('掌握状态').selectOption('pending');await expect(page.getByLabel('页码',{exact:true})).toHaveValue('1');await page.getByLabel('掌握状态').selectOption('all');
    await page.locator('.ef-wrong-row').first().getByRole('button',{name:'标记已掌握',exact:true}).click();await idle();await page.getByLabel('掌握状态').selectOption('mastered');await expect(page.locator('.ef-wrong-row')).toHaveCount(1);
    await page.getByLabel('掌握状态').selectOption('all');await page.getByLabel('来源试卷').selectOption('paper_review_1');await expect(page.locator('.ef-wrong-row')).toHaveCount(1);
    await page.getByRole('button',{name:'查看详情',exact:true}).click();await page.getByText(/历史练习 1 · .*0\/1 分/).click();await expect(page.getByRole('heading',{name:'我的作答',exact:true})).toBeVisible();
    await page.screenshot({path:output+'/wrong-detail-desktop.png',fullPage:true});
    await page.getByLabel('来源试卷').selectOption('');await page.getByRole('button',{name:'AI 一键分析错题',exact:true}).click();await idle();
    expect(await page.evaluate(()=>window.testPlugin.learning.state.points.length)).toBe(1);
    await page.evaluate(async()=>{const p=window.testPlugin;await p.service.resume(p.repo.attempts.find(a=>a.id==='attempt_review_1'));p.route='report';p.notify();});
    await page.getByRole('button',{name:'AI 分析本卷错题',exact:true}).click();await idle();expect(await page.evaluate(()=>window.testPlugin.learning.state.points.length)).toBe(1);
    checks.push('错题20/10条分页与跳转、筛选重置页码、已掌握筛选、试卷筛选、历史作答详情、两个批量入口不自动写笔记');

    await nav('试卷历史');await expect(page.locator('.ef-history-row')).toHaveCount(20);await page.getByLabel('每页条数').selectOption('10');await page.getByRole('button',{name:'下一页',exact:true}).click();await expect(page.getByLabel('页码',{exact:true})).toHaveValue('2');
    await page.getByLabel('试卷名称').fill('历史练习 25');await expect(page.locator('.ef-history-row')).toHaveCount(1);await expect(page.getByLabel('页码',{exact:true})).toHaveValue('1');
    await page.getByText('查看试卷',{exact:true}).click();await page.getByText(/第 1 题 · 历史错题 25/).click();await expect(page.getByRole('heading',{name:'标准答案',exact:true})).toBeVisible();
    await page.getByText('作答记录（1）',{exact:true}).click();await expect(page.getByRole('button',{name:'查看答卷',exact:true})).toBeVisible();await page.screenshot({path:output+'/history-detail-desktop.png',fullPage:true});
    await page.getByRole('button',{name:'查看答卷',exact:true}).click();await idle();await expect(page.getByText('我的作答：',{exact:false})).toBeVisible();
    checks.push('历史分页、名称搜索重置页码、完整试卷题目答案与解析、作答记录及报告跳转');

    await nav('题库');for(const name of ['新建题目','导入 JSON','导出 JSON','导出 Markdown','移除示例题'])await expect(page.getByRole('button',{name,exact:true})).toHaveCount(0);
    await page.getByLabel('真题年份').selectOption('ai_generated');await expect(page.locator('.ef-bank-question')).toHaveCount(0);await page.getByLabel('真题年份').selectOption('');
    await page.locator('.ef-bank-question').first().getByRole('button',{name:'编辑',exact:true}).click();await expect(page.getByRole('region',{name:'题目编辑'})).toBeVisible();await page.getByRole('region',{name:'题目编辑'}).getByRole('button',{name:'取消',exact:true}).click();
    await page.screenshot({path:output+'/bank-desktop.png',fullPage:false});checks.push('题库移除五项操作、保留编辑与AI来源筛选');
    await page.evaluate(async()=>{const p=window.testPlugin,base=p.repo.questions[0],bank=p.repo.banks.find(b=>b.subjectId===base.subjectId);await p.repo.saveBank({...bank,questions:[...bank.questions,...Array.from({length:101},(_,i)=>({...structuredClone(base),id:`q_all_${i}`,stem:`全部真题 ${i}：校验批次与题量。`}))]});p.notify();});
    await nav('组卷');await page.getByLabel('全部题目',{exact:false}).check();const total=await page.getByLabel('题目数量',{exact:true}).inputValue();expect(Number(total)).toBe(127);
    await page.getByRole('button',{name:'生成并预览',exact:true}).click();await expect(page.locator('.modal h2')).toHaveText('试卷已保存');await page.locator('.modal').getByRole('button',{name:'取消',exact:true}).click();await idle();expect(await page.evaluate(()=>window.testPlugin.repo.papers.at(-1).items.length)).toBe(127);
    await page.getByLabel('组卷类型').selectOption('ai');await expect(page.getByLabel('全部题目',{exact:false})).toHaveCount(0);await page.getByLabel('组卷类型').selectOption('mixed');await expect(page.getByLabel('全部题目',{exact:false})).toHaveCount(0);await page.getByLabel('组卷类型').selectOption('real');
    await page.screenshot({path:output+'/generate-desktop.png',fullPage:false});checks.push('真题全部生成127题、AI和混合不显示全部');

    for(const width of [375,812]){
        await page.setViewportSize({width,height:width===375?812:375});await page.emulateMedia({reducedMotion:'reduce'});
        for(const [label,key] of [['题库','bank'],['组卷','generate'],['错题','wrong'],['试卷历史','history']]){await nav(label);await noOverflow();if(width===375)await page.screenshot({path:output+`/${key}-mobile.png`,fullPage:false});}
    }
    await page.setViewportSize({width:375,height:812});await page.addStyleTag({content:':root{--background-primary:#20242b;--text-normal:#e6edf3;--text-muted:#adb7c3;--background-modifier-border:#69727e;--interactive-accent:#8ab4ff;--text-on-accent:#15191e;--text-error:#ff9d9d}body{background:#20242b;color:#e6edf3}button,input,select,textarea{background:#292f38;color:#e6edf3;border:1px solid #69727e}'});
    await nav('错题');await page.getByRole('button',{name:'查看详情',exact:true}).first().click();await noOverflow();await page.screenshot({path:output+'/wrong-dark-mobile.png',fullPage:true});
    await page.addStyleTag({content:'.ef-root{font-size:20px}.ef-meta{font-size:17px}'});await noOverflow();
    checks.push('375px竖屏、812px横屏四页无横向溢出，减少动画、暗色与放大字体检查');
    expect(errors).toEqual([]);await writeFile(output+'/results.json',JSON.stringify({result:'通过',checks,errors,realVaultTouched:false,ai:'模拟provider，无真实模型请求'},null,2));console.log(JSON.stringify({result:'通过',checks,output},null,2));
}catch(error){await page.screenshot({path:output+'/failure.png',fullPage:true});throw error;}
finally{await browser.close();await new Promise(r=>server.close(r));}
