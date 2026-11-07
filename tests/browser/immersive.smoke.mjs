import {build} from 'esbuild';
import {chromium,expect} from '@playwright/test';
import {createServer} from 'node:http';
import {readFile,mkdir} from 'node:fs/promises';
import {resolve} from 'node:path';

const output=process.env.EXAMFLOW_TEST_OUTPUT??'D:/plan&exec&test/20261107-ExamFlow-考试沉浸模式/log/browser';
await mkdir(output,{recursive:true});
const bundle=await build({entryPoints:['tests/browser/core-harness.tsx'],bundle:true,write:false,format:'iife',target:'es2022',alias:{obsidian:resolve('tests/browser/obsidian-mock.ts')}});
const css=await readFile('styles.css','utf8'),png=await readFile('tests/fixtures/question-image.png');
const html=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>:root{--font-interface:system-ui;--background-primary:#fff;--text-normal:#20242b;--text-muted:#57606a;--background-modifier-border:#d0d7de;--interactive-accent:#285ac5;--text-on-accent:#fff;--text-error:#b42318}*{box-sizing:border-box}body{margin:0}button,input,select,textarea{font:inherit}.modal{position:fixed;inset:10%;z-index:10;background:white;padding:24px;border:1px solid #285ac5;overflow:auto}${css}</style><div id="app"></div><script>${bundle.outputFiles[0].text.replaceAll('</script>','<\\/script>')}</script></html>`;
const server=createServer((req,res)=>{if(req.url==='/asset.png'){res.setHeader('Content-Type','image/png');res.end(png);return;}res.setHeader('Content-Type','text/html;charset=utf-8');res.end(html);});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
let browser;
try{
    browser=await chromium.launch({channel:'msedge',headless:true});
    const page=await browser.newPage({viewport:{width:1280,height:900}}),errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto(`http://127.0.0.1:${server.address().port}`);await page.waitForFunction(()=>window.testPlugin);
    await page.evaluate(async()=>{
        const p=window.testPlugin;
        p.app.vault={getAbstractFileByPath:path=>({path,extension:'png'}),getResourcePath:()=>'/asset.png',on:()=>({}),offref:()=>{}};
        p.app.workspace={openLinkText:async()=>{}};
        const bank=p.repo.banks.find(b=>b.subjectId==='subj_comprehensive');
        await p.repo.saveBank({...bank,questions:bank.questions.slice(0,2).map(q=>({...q,stem:'根据下图判断系统结构。\n![[附件/test.png|320]]',options:[{key:'A',text:'选项 A'},{key:'B',text:'选项 B'}]}))});
        const paper=await p.service.generateCore({examId:p.activeExam.id,subjectIds:['subj_comprehensive'],mode:'real',questionCounts:{single_choice:2},durationMinutes:10,excludeRecentPapers:0,allowRepeatWithinPaper:false});
        await p.service.begin(paper);window.immersivePaperId=paper.id;p.route='exam';p.notify();
    });
    const enter=()=>page.getByRole('button',{name:'进入沉浸模式',exact:true}).click();
    const leave=()=>page.getByRole('button',{name:'退出沉浸',exact:true}).click();
    const cancel=()=>page.locator('.modal').getByRole('button',{name:'取消',exact:true}).click();
    const confirm=()=>page.locator('.modal').getByRole('button',{name:'确认',exact:true}).click();
    const state=()=>page.evaluate(()=>{const a=window.testPlugin.service.current;return {id:a.id,deadline:a.deadlineAt,started:a.startedAt};});
    await expect(page.getByRole('timer')).toBeVisible();await expect(page.getByText('题号导航',{exact:true})).toBeVisible();
    const before=await state();
    await enter();await expect(page.getByRole('button',{name:'退出沉浸',exact:true})).toBeFocused();
    await expect(page.locator('header,nav,main>h2,.ef-exam h3,.ef-exam details,.ef-palette')).toHaveCount(0);
    await expect(page.getByRole('timer')).toHaveCount(0);await expect(page.getByText(/^已答 /)).toHaveCount(0);
    await expect(page.getByText('已保存',{exact:true})).toHaveCount(0);await expect(page.getByText('保存中',{exact:true})).toHaveCount(0);
    await expect(page.getByText(/参考答案/)).toHaveCount(0);await expect(page.locator('.ef-exam img')).toHaveCount(1);
    await page.locator('fieldset input').nth(1).check();
    await page.getByRole('button',{name:'标记疑问',exact:true}).click();await expect(page.getByRole('button',{name:'取消标记',exact:true})).toBeVisible();
    await page.getByRole('button',{name:'下一题',exact:true}).click();await page.getByRole('button',{name:'上一题',exact:true}).click();
    await expect(page.locator('fieldset input').nth(1)).toBeChecked();expect(await state()).toEqual(before);
    await page.screenshot({path:output+'/immersive-desktop.png',fullPage:true});
    await leave();await expect(page.getByRole('timer')).toBeVisible();await expect(page.getByRole('navigation')).toBeVisible();
    await expect(page.locator('fieldset input').nth(1)).toBeChecked();await enter();

    // 保存异常和操作异常都必须可见，恢复后可继续作答。
    await page.evaluate(()=>{const p=window.testPlugin;window.originalSaveAttempt=p.repo.saveAttempt;p.repo.saveAttempt=async()=>{throw new Error('模拟保存失败');};});
    await page.getByRole('button',{name:'下一题',exact:true}).click();
    await expect(page.getByText('保存失败，请重试',{exact:true})).toBeVisible();await expect(page.getByText('模拟保存失败',{exact:true})).toBeVisible();
    await page.evaluate(()=>{window.testPlugin.repo.saveAttempt=window.originalSaveAttempt;});
    await page.getByRole('button',{name:'下一题',exact:true}).click();await expect(page.getByRole('alert')).toHaveCount(0);

    // 真实浏览器全屏与沉浸彼此独立；错误留在考试容器内。
    await page.evaluate(()=>{document.querySelector('.ef-exam').requestFullscreen=()=>Promise.reject(new Error('模拟全屏失败'));});
    await page.getByRole('button',{name:'全屏',exact:true}).click();await expect(page.locator('.ef-exam').getByRole('alert')).toHaveText('模拟全屏失败');
    await page.evaluate(()=>{delete document.querySelector('.ef-exam').requestFullscreen;});
    await page.getByRole('button',{name:'全屏',exact:true}).click();
    await expect.poll(()=>page.evaluate(()=>document.fullscreenElement?.classList.contains('ef-exam'))).toBe(true);
    await leave();await expect.poll(()=>page.evaluate(()=>!!document.fullscreenElement)).toBe(true);
    await enter();await page.getByRole('button',{name:'退出全屏',exact:true}).click();
    await expect.poll(()=>page.evaluate(()=>!!document.fullscreenElement)).toBe(false);await expect(page.getByRole('button',{name:'退出沉浸',exact:true})).toBeVisible();
    await page.getByRole('button',{name:'全屏',exact:true}).click();
    await page.getByRole('button',{name:'交卷',exact:true}).click();await expect(page.locator('.modal h2')).toHaveText('确认交卷');
    expect(await page.evaluate(()=>document.fullscreenElement)).toBeNull();await cancel();
    await expect(page.getByRole('button',{name:'退出沉浸',exact:true})).toBeVisible();
    await page.setViewportSize({width:420,height:850});await page.screenshot({path:output+'/immersive-mobile.png',fullPage:true});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await page.getByRole('button',{name:'交卷',exact:true}).click();await confirm();
    await expect(page.getByRole('heading',{name:'报告',exact:true})).toBeVisible();await expect(page.locator('.ef-immersive')).toHaveCount(0);
    await expect(page.getByText(/参考答案/)).toHaveCount(2);

    const resume=()=>page.evaluate(async()=>{const p=window.testPlugin;await p.service.begin(p.repo.papers.find(paper=>paper.id===window.immersivePaperId));p.route='exam';p.notify();});
    await resume();await expect(page.getByRole('button',{name:'进入沉浸模式',exact:true})).toBeVisible();await enter();
    await page.evaluate(()=>{const p=window.testPlugin;p.route='home';p.notify();});await expect(page.getByRole('heading',{name:'首页',exact:true})).toBeVisible();
    await page.getByRole('navigation').getByRole('button',{name:'考试',exact:true}).click();await expect(page.getByRole('button',{name:'进入沉浸模式',exact:true})).toBeVisible();
    await enter();await page.evaluate(async()=>{const p=window.testPlugin;p.service.current.deadlineAt=new Date(Date.now()-1000).toISOString();await p.service.flush();await p.service.checkDeadline();});
    await expect(page.getByText('本次作答已结束，答案已锁定。',{exact:true})).toBeVisible();await expect(page.locator('.ef-immersive')).toHaveCount(0);
    expect(await page.evaluate(()=>window.testPlugin.service.current.autoSubmitted)).toBe(true);
    await resume();await enter();await page.evaluate(async()=>{const p=window.testPlugin;await p.service.abandon(p.service.current);});
    await expect(page.locator('.ef-immersive')).toHaveCount(0);await expect(page.getByRole('navigation')).toBeVisible();

    // 不同作答控件使用同一沉浸模式，分值只在普通界面显示。
    for(const type of ['multiple_choice','true_false','fill_blank','case_analysis','essay']){
        await page.evaluate(async type=>{
            const p=window.testPlugin,base=p.repo.papers.find(paper=>paper.id===window.immersivePaperId),paper=structuredClone(base),q=structuredClone(base.items[0].snapshot);
            q.id=`q_immersive_${type}`;q.type=type;q.stem=type==='fill_blank'?'请填写 {{1}}。':'请根据题意作答。';
            q.options=type==='multiple_choice'?[{key:'A',text:'选项 A'},{key:'B',text:'选项 B'}]:undefined;
            q.answer=type==='multiple_choice'?{kind:type,optionKeys:['A']}:type==='true_false'?{kind:type,value:true}:type==='fill_blank'?{kind:type,blanks:[{accepted:['API']}]}:{kind:'subjective',referenceAnswer:'参考解法',rubric:[{id:'rubric_1',description:'约束说明',points:1}]};
            paper.id=`paper_immersive_${type}`;paper.items=[{index:0,questionId:q.id,questionVersion:q.version,snapshot:q,points:1}];paper.totalPoints=1;
            await p.repo.savePaper(paper);await p.service.begin(paper);p.route='exam';p.notify();
        },type);
        await enter();
        if(type==='multiple_choice')await page.getByRole('checkbox').first().check();
        else if(type==='true_false')await page.getByRole('radio').first().check();
        else if(type==='fill_blank')await page.getByRole('textbox').fill('API');
        else await page.getByRole('textbox').fill('已填写的主观作答');
        if(type==='case_analysis')await expect(page.getByLabel('约束说明',{exact:true})).toBeVisible();
        await leave();
        if(type==='multiple_choice')await expect(page.getByRole('checkbox').first()).toBeChecked();
        else if(type==='true_false')await expect(page.getByRole('radio').first()).toBeChecked();
        else await expect(page.getByRole('textbox')).toHaveValue(type==='fill_blank'?'API':'已填写的主观作答');
        await page.evaluate(async()=>{const p=window.testPlugin;await p.service.abandon(p.service.current);});
    }
    expect(errors).toEqual([]);
    console.log('通过：手动进入退出与焦点、隐藏全部辅助信息、图片和单选/多选/判断/填空/案例/论文作答保留、标记切题、后台计时、保存及全屏错误可见、全屏独立、交卷确认和取消、交卷/超时/放弃/离开恢复、桌面及移动端无溢出。');
}finally{
    await browser?.close();await new Promise(resolve=>server.close(resolve));
}
