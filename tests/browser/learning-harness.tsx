import {h,render} from 'preact';
import type {App,PluginManifest} from 'obsidian';
import ExamFlowPlugin from '../../src/main';
import {AppView} from '../../src/ui/app';
import {Repository} from '../../src/data/repository';
import {Storage} from '../../src/data/storage';
import {ExamService} from '../../src/services';
import {memoryAdapter} from '../fixtures/memory';
import {defaults,parseSettings} from '../../src/settings';
import {clone,meta} from '../../src/core';
import {newQuestion} from '../../src/seed';
import {buildCorePaper} from '../../src/domain/core-paper';
import {startAttempt,saveAnswer,submitAttempt} from '../../src/domain/attempt';
import type {ChatRequest} from '../../src/types/domain';

Object.assign(HTMLElement.prototype,{
    empty(this:HTMLElement){this.replaceChildren();},setText(this:HTMLElement,text:string){this.textContent=text;},addClass(this:HTMLElement,name:string){this.classList.add(name);},
    createEl(this:HTMLElement,tag:string,options:{text?:string;cls?:string;attr?:Record<string,string>}={}){const el=document.createElement(tag);el.textContent=options.text??'';el.className=options.cls??'';for(const[k,v]of Object.entries(options.attr??{}))el.setAttribute(k,v);this.append(el);return el;}
});
async function boot(){
    const adapter=memoryAdapter(),repo=new Repository(new Storage(adapter,'learning-browser'),'ExamFlow');await repo.load();await repo.migrateBanks();
    const app={vault:{adapter,on:()=>({}),offref:()=>{},getAbstractFileByPath:()=>null},workspace:{openLinkText:async(path:string)=>{Object.assign(window,{openedKnowledgeNote:path});}}};
    const p=new ExamFlowPlugin(app as unknown as App,{} as PluginManifest);Object.assign(p,{app,repo,route:'wrong'});
    p.settings=parseSettings({...clone(defaults),privacy:{...defaults.privacy,aiEnabled:true},llm:{...defaults.llm,model:'mock-learning'}});
    p.saveData=async()=>{};
    p.service=new ExamService(repo,p.notify,error=>{throw error;});
    const requests:ChatRequest[]=[];let sequence=0;
    Object.assign(p,{provider:{id:'mock-learning',chat:async(request:ChatRequest)=>{
        requests.push(request);const content=request.messages.at(-1)!.content,payload=JSON.parse(typeof content==='string'?content:content.find(c=>c.type==='text')!.text);
        if(payload.input)return {content:JSON.stringify({summary:'混淆了隔离级别的可见性保证。',points:[{existingId:payload.knowledge?.find((k:{name:string})=>k.name==='数据库隔离级别')?.id,name:'数据库隔离级别',meaning:'事务读取的可见性保证',explanation:'区分读已提交、可重复读和可串行化。',advice:'比较脏读、不可重复读和幻读的边界。',reason:'confusion',evidence:'B',uncertain:false}]}),model:'mock-learning',latencyMs:1};
        const subjects=['并发事务的快照可见性','加密认证证书的信任关系','服务拆分的部署边界','可靠性冗余模型的故障隔离'];
        return {content:JSON.stringify({questions:Array.from({length:payload.count},()=>{const at=sequence++,topic=subjects[at%subjects.length];return {type:payload.type,stem:`${topic}应该怎样分析？第${at}题`,options:[{key:'A',text:`正确机制${at}`},{key:'B',text:`错误方法${at}`}],answer:{kind:'single_choice',optionKey:'A'},explanation:`${topic}需要结合约束分析。`,knowledgePointIds:payload.target?[payload.target.id]:[],sourceNotePaths:payload.notes.map((n:{path:string})=>n.path)};})}),model:'mock-learning',latencyMs:1};
    }}});
    const q={...newQuestion(),...meta('q'),examId:repo.exams[0]!.id,subjectId:'subj_comprehensive',stem:'数据库事务隔离级别能保证哪些读取行为？',knowledgePointIds:[],source:{type:'real_exam' as const,nature:'official' as const,examYear:2020,examSession:'下'},reviewStatus:'approved' as const,generationMethod:'import' as const};
    await repo.saveBank({...repo.banks.find(b=>b.subjectId===q.subjectId)!,questions:[q]});
    const cfg={examId:q.examId,subjectIds:[q.subjectId],mode:'real' as const,questionCounts:{single_choice:1},durationMinutes:30,excludeRecentPapers:0,allowRepeatWithinPaper:false};
    const paper=buildCorePaper(cfg,repo.exams[0]!,[q]);await repo.savePaper(paper);const a=startAttempt(paper,[],new Date(Date.now()-60000));await repo.saveAttempt(submitAttempt(paper,saveAnswer(a,q.id,{kind:'single_choice',optionKey:'B'},new Date(Date.now()-30000))));
    await p.initializeLearning();render(h(AppView,{plugin:p}),document.getElementById('app')!);Object.assign(window,{testPlugin:p,providerRequests:requests});
}
void boot();
