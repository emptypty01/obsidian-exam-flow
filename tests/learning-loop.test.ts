import {test,expect} from 'vitest';
import {Repository} from '../src/data/repository';
import {Storage} from '../src/data/storage';
import {memoryAdapter} from './fixtures/memory';
import {LoopStore} from '../src/learning/store';
import {KnowledgeNotes,AI_START,AI_END,readStudyNotes,aiSection} from '../src/learning/notes';
import {WrongAnalysis,type AnalysisScope} from '../src/learning/analysis';
import {LearningGeneration} from '../src/learning/generation';
import {pointStatistics,taskStale} from '../src/learning/evidence';
import {newQuestion} from '../src/seed';
import {buildCorePaper} from '../src/domain/core-paper';
import {startAttempt,saveAnswer,submitAttempt,adjustScore} from '../src/domain/attempt';
import {clone,hash,meta} from '../src/core';
import {parseSettings,defaults} from '../src/settings';
import type {Question,PaperConfig,LLMProvider,ChatRequest,UserAnswer} from '../src/types/domain';
import type {AnalysisResult,PointRecord} from '../src/learning/model';
import {writeBackup,parseBundle,restoreBundle} from '../src/data/backup';
import {CompatibleProvider} from '../src/ai/provider';
import {suggestGrade} from '../src/ai/tasks';

// Existing note-management cases explicitly adopt generated points under the new two-step contract.
async function analyzeAndSave(analysis:WrongAnalysis,scope:AnalysisScope){
    const report=await analysis.run(scope);
    for(const task of analysis.store.state.tasks.filter(t=>t.status==='generated'&&t.result&&!taskStale(analysis.store.repo,t))){
        try{await analysis.save(task.id,task.result!.points.map((_,i)=>i));}
        catch{report.completed--;report.failed++;}
    }
    return report;
}
const folder='领域/易错知识点';
async function setup(){const adapter=memoryAdapter(),repo=new Repository(new Storage(adapter,'loop-test'),'ExamFlow');await repo.load();await repo.migrateBanks();const store=new LoopStore(repo);await store.load();return {adapter,repo,store};}
const config=(repo:Repository,subject='subj_comprehensive',type='single_choice'):PaperConfig=>({examId:repo.exams[0]!.id,subjectIds:[subject],mode:'real',questionCounts:{[type]:1},durationMinutes:30,excludeRecentPapers:0,allowRepeatWithinPaper:false,seed:1});
function question(repo:Repository,stem='数据库事务隔离级别的语义是什么？'):Question {return {...newQuestion(),...meta('q'),examId:repo.exams[0]!.id,subjectId:'subj_comprehensive',stem,knowledgePointIds:[],source:{type:'real_exam',nature:'official'},reviewStatus:'approved',generationMethod:'import'};}
async function attempt(repo:Repository,q:Question,date='2026-10-20T08:00:00Z',answer:UserAnswer={kind:'single_choice',optionKey:'B'}){
    const paper=buildCorePaper(config(repo,q.subjectId,q.type),repo.exams[0]!,[q]);await repo.savePaper(paper);
    const a=startAttempt(paper,[],new Date(date));const result=submitAttempt(paper,saveAnswer(a,q.id,answer,new Date(Date.parse(date)+1000)),new Date(Date.parse(date)+2000));await repo.saveAttempt(result);return result;
}
const analysisResult=(existingId?:string):AnalysisResult=>({summary:'需要区分隔离级别。',points:[{existingId,name:'数据库隔离级别',meaning:'事务隔离的可见性保证',explanation:'读已提交与可重复读保证不同。',advice:'比较各级别对读取可见性的保证。',reason:'confusion',evidence:'B',uncertain:false}]});
function mockProvider(response:(r:ChatRequest)=>unknown){const requests:ChatRequest[]=[];return {requests,provider:{id:'mock',chat:async(r:ChatRequest)=>{requests.push(r);return {content:JSON.stringify(response(r)),model:'mock',latencyMs:1};}} satisfies LLMProvider};}
async function addPoint(store:LoopStore,name='数据库隔离级别'){
    const kp={...meta('kp'),name,examId:store.repo.exams[0]!.id,subjectId:'subj_comprehensive',chapterIds:[],syllabusNodeIds:[],importance:3 as const,relatedNotePaths:[],tags:[]};await store.repo.saveKnowledge(kp);
    const p:PointRecord={id:kp.id,name,meaning:'事务隔离的可见性保证',examId:kp.examId,subjectIds:[kp.subjectId],path:`${folder}/${kp.id}.md`,aiHash:hash('学习正文')};
    await store.mutate(s=>s.points.push(p));await store.repo.storage.writeText(p.path,`---\nexamflow_id: ${p.id}\n---\n${AI_START}\n学习正文\n${AI_END}\n\n## 人工补充\n手写内容`);return p;
}
function generationMock(){let n=0;return mockProvider(r=>{const content=r.messages.at(-1)!.content;const payload=JSON.parse(typeof content==='string'?content:content.find(c=>c.type==='text')!.text);return {questions:Array.from({length:payload.count},()=>{
    const topics=['事务隔离的读取一致性','分布式共识协议的选举过程','网络身份认证的证书链','编译器语法分析的状态转移','软件可靠性的冗余设计'];
    const i=n++;return {type:payload.type,stem:`${topics[i%topics.length]}应采用什么机制？${i}`,options:[{key:'A',text:`正确机制${i}`},{key:'B',text:`不相关条件${i}`}],answer:{kind:'single_choice',optionKey:'A'},explanation:`结合${topics[i%topics.length]}可知选A。`,knowledgePointIds:payload.target?[payload.target.id]:[],sourceNotePaths:payload.notes?.map((x:{path:string})=>x.path)??[]};
})};});}

test('旧设置补齐目录与授权；拒绝 vault 外路径',()=>{
    const raw=clone(defaults) as Partial<typeof defaults>;delete raw.knowledgeFolder;delete (raw.privacy as Partial<typeof defaults.privacy>).learningGrants;
    expect(parseSettings(raw).knowledgeFolder).toBe(defaults.knowledgeFolder);expect(parseSettings(raw).privacy.learningGrants).toEqual([]);
    expect(()=>parseSettings({...defaults,knowledgeFolder:'../private'})).toThrow();
});

test('分析后显式保存笔记，重跑不重复调用，重启可读取任务与稳定标识',async()=>{
    const {repo,store}=await setup(),q=question(repo);await attempt(repo,q);
    const mock=mockProvider(()=>analysisResult()),notes=new KnowledgeNotes(store,()=>folder),analysis=new WrongAnalysis(store,notes,()=>mock.provider,async()=>true,()=>false,async()=>{throw new Error('不应读取图片');});
    expect(await analyzeAndSave(analysis,{examId:q.examId})).toEqual({completed:1,skipped:0,failed:0});
    const point=store.state.points[0]!,text=await repo.storage.readText(point.path);expect(text).toContain('## 人工补充');expect(text).toContain('B');expect(text).toContain('有效作答 1 次');expect(text).toContain('obsidian://examflow?attempt=');
    expect(await analyzeAndSave(analysis,{examId:q.examId})).toEqual({completed:0,skipped:1,failed:0});expect(mock.requests).toHaveLength(1);
    const loaded=new LoopStore(repo);await loaded.load();expect(loaded.state.tasks[0]!.status).toBe('completed');expect(loaded.state.points[0]!.id).toBe(point.id);
});

test('分析证据必须来自作答；拒绝模型伪造其他考试的知识点',async()=>{
    const {repo,store}=await setup(),q=question(repo);await attempt(repo,q);let result=analysisResult();result.points[0]!.evidence='并不存在的作答';
    const mock=mockProvider(()=>result),analysis=new WrongAnalysis(store,new KnowledgeNotes(store,()=>folder),()=>mock.provider,async()=>true,()=>true,async()=> '');
    expect((await analyzeAndSave(analysis,{examId:q.examId})).failed).toBe(1);expect(store.state.points).toHaveLength(0);
    result=analysisResult('kp_outside');expect((await analyzeAndSave(analysis,{examId:q.examId})).failed).toBe(1);expect(store.state.tasks[0]!.error).toContain('授权考试范围');
});

test('含图题不支持图片时不调用模型；支持后发送真实多模态内容',async()=>{
    const {repo,store}=await setup(),q=question(repo,'分析图中事务 ![[ExamFlow/files/2020下-综合知识/图.png]]');await attempt(repo,q);let supported=false;
    const mock=mockProvider(()=>analysisResult()),analysis=new WrongAnalysis(store,new KnowledgeNotes(store,()=>folder),()=>mock.provider,async()=>true,()=>supported,async()=> 'data:image/png;base64,AA==');
    expect((await analyzeAndSave(analysis,{examId:q.examId})).failed).toBe(1);expect(mock.requests).toHaveLength(0);supported=true;
    expect((await analyzeAndSave(analysis,{examId:q.examId})).completed).toBe(1);expect(JSON.stringify(mock.requests)).toContain('image_url');
});

test('缺失图片不发送仅有文本的分析请求',async()=>{
    const {repo,store}=await setup(),q=question(repo,'题目 ![[missing.png]]');await attempt(repo,q);
    const mock=mockProvider(()=>analysisResult()),analysis=new WrongAnalysis(store,new KnowledgeNotes(store,()=>folder),()=>mock.provider,async()=>true,()=>true,async()=>{throw new Error('图片附件缺失');});
    expect((await analyzeAndSave(analysis,{examId:q.examId})).failed).toBe(1);expect(mock.requests).toHaveLength(0);
});

test('笔记人工区保留，人工修改 AI 区需确认；重试复用已生成结果',async()=>{
    const {repo,store,adapter}=await setup(),q=question(repo);await attempt(repo,q);
    const mock=mockProvider(()=>analysisResult()),notes=new KnowledgeNotes(store,()=>folder),analysis=new WrongAnalysis(store,notes,()=>mock.provider,async()=>true,()=>false,async()=> '');await analyzeAndSave(analysis,{examId:q.examId});
    const p=store.state.points[0]!;let text=(await repo.storage.readText(p.path))!;await adapter.write(p.path,text+'我的独立补充\n');
    const a=await attempt(repo,q,'2026-10-21T08:00:00Z');await analyzeAndSave(analysis,{examId:q.examId,attemptId:a.id});expect(await adapter.read(p.path)).toContain('我的独立补充');
    text=await adapter.read(p.path);await adapter.write(p.path,text.replace('## 重点解释','我手改的解释'));
    const b=await attempt(repo,q,'2026-10-22T08:00:00Z');expect((await analyzeAndSave(analysis,{examId:q.examId,attemptId:b.id})).failed).toBe(1);
    const calls=mock.requests.length,task=store.state.tasks.at(-1)!;expect(task.result).toBeDefined();
    const allowed=new WrongAnalysis(store,new KnowledgeNotes(store,()=>folder,async()=>true),()=>mock.provider,async()=>true,()=>false,async()=> '');await allowed.save(task.id,task.result!.points.map((_,i)=>i));
    expect(mock.requests).toHaveLength(calls);expect(await adapter.read(p.path)).toContain('我的独立补充');
});

test('外部并发修改即使 baseline 被重新读取也不能覆盖',async()=>{
    const {repo,adapter}=await setup(),path='notes/concurrent.md';await repo.storage.writeText(path,'原文');const expected=await repo.storage.readText(path);await adapter.write(path,'其他端修改');await repo.storage.readText(path);
    await expect(repo.storage.writeText(path,'AI 内容',expected)).rejects.toThrow('外部修改');expect(await adapter.read(path)).toBe('其他端修改');
});

test('撤销遇到后续人工编辑时停止；无后续修改时可撤销',async()=>{
    const {repo,store,adapter}=await setup(),q=question(repo);await attempt(repo,q);const mock=mockProvider(()=>analysisResult()),notes=new KnowledgeNotes(store,()=>folder);
    await analyzeAndSave(new WrongAnalysis(store,notes,()=>mock.provider,async()=>true,()=>false,async()=> ''),{examId:q.examId});
    const r=store.state.revisions[0]!;await adapter.write(r.path,r.after+'后续编辑');await expect(notes.undo(r.id)).rejects.toThrow('后续修改');
    await adapter.write(r.path,r.after);await notes.undo(r.id);expect(await adapter.read(r.path)).toContain('已撤销');expect(store.state.tasks[0]!.status).toBe('undone');
});

test('递归读取手写笔记不跟随目录外链接，修改后读取最新内容',async()=>{
    const {repo,store}=await setup();await repo.storage.writeText(`${folder}/子目录/手写.md`,'隔离级别\n[[私人/目录外笔记]]');await repo.storage.writeText('私人/目录外笔记.md','不应发送的内容');
    let notes=await readStudyNotes(store,folder,repo.exams[0]!.id,'subj_comprehensive');expect(notes).toHaveLength(1);expect(notes[0]!.text).not.toContain('不应发送的内容');
    await repo.storage.writeText(notes[0]!.path,'修改后的隔离级别');const next=await readStudyNotes(store,folder,repo.exams[0]!.id,'subj_comprehensive');expect(next[0]!.version).not.toBe(notes[0]!.version);expect(store.state.points).toHaveLength(0);
});

test('移动后通过稳定身份更新路径；删除不自动重建，可显式恢复',async()=>{
    const {repo,store,adapter}=await setup(),q=question(repo);await attempt(repo,q);const mock=mockProvider(()=>analysisResult()),notes=new KnowledgeNotes(store,()=>folder);
    const analysis=new WrongAnalysis(store,notes,()=>mock.provider,async()=>true,()=>false,async()=> '');await analyzeAndSave(analysis,{examId:q.examId});
    const point=store.state.points[0]!,original=point.path,moved=`${folder}/改名.md`;await adapter.rename(original,moved);await readStudyNotes(store,folder,q.examId,q.subjectId);expect(store.state.points[0]!.path).toBe(moved);
    await adapter.remove(moved);const a=await attempt(repo,q,'2026-10-21T08:00:00Z');expect((await analyzeAndSave(analysis,{examId:q.examId,attemptId:a.id})).failed).toBe(1);expect(await adapter.exists(moved)).toBe(false);
    await notes.repair(point.id,'restore');expect(await adapter.exists(moved)).toBe(true);
});

test('掌握依据是跨日三道不同题，重复同题不足；后来失分及删除依据会重算',async()=>{
    const {repo,store}=await setup(),p=await addPoint(store),q=question(repo);q.knowledgePointIds=[p.id];
    for(let i=0;i<3;i++)await attempt(repo,q,`2026-10-${20+i}T08:00:00Z`,{kind:'single_choice',optionKey:'A'});
    expect(pointStatistics(store)[0]!.mastered).toBe(false);
    await attempt(repo,{...q,...meta('q')},'2026-10-23T08:00:00Z',{kind:'single_choice',optionKey:'A'});
    const third=await attempt(repo,{...q,...meta('q')},'2026-10-24T08:00:00Z',{kind:'single_choice',optionKey:'A'});expect(pointStatistics(store)[0]!.mastered).toBe(true);
    await attempt(repo,q,'2026-10-25T08:00:00Z');expect(pointStatistics(store)[0]!.mastered).toBe(false);
    repo.attempts=repo.attempts.filter(a=>a.id!==third.id);expect(pointStatistics(store)[0]!.mastered).toBe(false);
});

test('主观题未确认和多知识点整题评分不制造证据；确认维度评分后只按映射计算',async()=>{
    const {repo,store}=await setup(),p=await addPoint(store),other=await addPoint(store,'事务并发控制');
    const q={...question(repo),subjectId:'subj_essay',type:'essay' as const,options:undefined,knowledgePointIds:[p.id,other.id],scoringRule:{...newQuestion().scoringRule,points:10},answer:{kind:'subjective' as const,referenceAnswer:'需要结合事务分析。',rubric:[{id:'r1',description:'隔离',points:5,knowledgePointIds:[p.id]},{id:'r2',description:'并发',points:5,knowledgePointIds:[other.id]}]}};
    const a=await attempt(repo,q,'2026-10-20T08:00:00Z',{kind:'subjective',text:'论证'}),paper=repo.papers.find(x=>x.id===a.paperId)!;
    expect(pointStatistics(store).every(s=>!s.outcomes.some(e=>e.confirmed))).toBe(true);
    await repo.saveAttempt(adjustScore(paper,a,q.id,9,'已确认'));expect(pointStatistics(store).every(s=>s.outcomes.length===0)).toBe(true);
    await repo.saveAttempt(adjustScore(paper,repo.attempts.find(x=>x.id===a.id)!,q.id,9,'确认维度',[{rubricItemId:'r1',points:5},{rubricItemId:'r2',points:4}]));
    expect(pointStatistics(store).find(s=>s.point.id===p.id)!.outcomes[0]!.ratio).toBe(1);expect(pointStatistics(store).find(s=>s.point.id===p.id)!.wrongCount).toBe(0);expect(pointStatistics(store).find(s=>s.point.id===other.id)!.outcomes[0]!.ratio).toBe(0.8);expect(pointStatistics(store).find(s=>s.point.id===other.id)!.wrongCount).toBe(1);
    expect(()=>adjustScore(paper,a,q.id,9,'无效维度',[{rubricItemId:'r1',points:5}])).toThrow('维度评分');
});

test('改分后旧分析依据标记过期，不自动调用模型',async()=>{
    const {repo,store}=await setup(),q=question(repo),a=await attempt(repo,q),mock=mockProvider(()=>analysisResult());
    await analyzeAndSave(new WrongAnalysis(store,new KnowledgeNotes(store,()=>folder),()=>mock.provider,async()=>true,()=>false,async()=> ''),{examId:q.examId});
    await repo.saveAttempt(adjustScore(repo.papers.find(p=>p.id===a.paperId)!,a,q.id,1,'复核正确'));expect(taskStale(repo,store.state.tasks[0]!)).toBe(true);expect(mock.requests).toHaveLength(1);
});

test('重点题量不足在模型调用前拒绝；真题部分保持原范围',async()=>{
    const {repo,store}=await setup(),p=await addPoint(store),other=await addPoint(store,'并发锁'),mock=generationMock();
    const generation=new LearningGeneration(store,()=>folder,()=>mock.provider,async()=>true,()=>false,async()=> '');
    await expect(generation.draft({...config(repo),mode:'ai',includeFocusKnowledge:true,focusQuestionCount:1,focusKnowledgePointIds:[p.id,other.id]})).rejects.toThrow('不足以覆盖');expect(mock.requests).toHaveLength(0);
});

test('重点题引用最新笔记；采用后自动入库、快照独立，并发采用只保存一份',async()=>{
    const {repo,store}=await setup(),p=await addPoint(store),mock=generationMock();await repo.storage.writeText(p.path,(await repo.storage.readText(p.path))!+'最新补充解释');
    const generation=new LearningGeneration(store,()=>folder,()=>mock.provider,async()=>true,()=>false,async()=> '');
    const before=repo.questions.length,commit=await generation.draft({...config(repo),mode:'ai',includeFocusKnowledge:true,focusKnowledgePointIds:[p.id]});
    expect(JSON.stringify(mock.requests)).toContain('最新补充解释');expect(repo.questions).toHaveLength(before);
    const [paper,same]=await Promise.all([generation.adopt(commit),generation.adopt(commit)]);expect(same.id).toBe(paper.id);expect(repo.questions).toHaveLength(before+1);expect(repo.papers.filter(p=>p.id===paper.id)).toHaveLength(1);expect(paper.items[0]!.snapshot.knowledgePointIds).toEqual([p.id]);
    const q=repo.questions.find(q=>q.id===paper.items[0]!.questionId)!;await repo.saveQuestion({...q,stem:'用户修改'});expect(paper.items[0]!.snapshot.stem).not.toBe('用户修改');
});

test('试卷保存失败后重启恢复沿用 ID，不重复生成或插入题目',async()=>{
    const {repo,store,adapter}=await setup(),mock=generationMock(),generation=new LearningGeneration(store,()=>folder,()=>mock.provider,async()=>true,()=>false,async()=> '');
    const commit=await generation.draft({...config(repo),mode:'ai'}),save=repo.savePaper.bind(repo);repo.savePaper=async()=>{throw new Error('磁盘错误');};
    await expect(generation.adopt(commit)).rejects.toThrow('磁盘错误');const count=repo.questions.length,paperId=store.state.commits[0]!.paper!.id;expect(store.state.commits[0]!.status).toBe('saving');
    const loaded=new Repository(new Storage(adapter,'restart'),'ExamFlow');await loaded.load();const recoveredStore=new LoopStore(loaded);await recoveredStore.load();
    const recover=new LearningGeneration(recoveredStore,()=>folder,()=>mock.provider,async()=>true,()=>false,async()=> '');expect(await recover.recover()).toEqual([]);expect(loaded.questions).toHaveLength(count);expect(loaded.papers[0]!.id).toBe(paperId);expect(mock.requests).toHaveLength(1);repo.savePaper=save;
});

test('生成草稿复用避免重复模型费用；笔记变化后重新生成',async()=>{
    const {repo,store}=await setup(),p=await addPoint(store),mock=generationMock(),generation=new LearningGeneration(store,()=>folder,()=>mock.provider,async()=>true,()=>false,async()=> '');
    const cfg={...config(repo),mode:'ai' as const,referenceNotePaths:[p.path]};const a=await generation.draft(cfg),b=await generation.draft(cfg);expect(a).toBe(b);expect(mock.requests).toHaveLength(1);
    await repo.storage.writeText(p.path,(await repo.storage.readText(p.path))!+'修改参考');expect(await generation.draft(cfg)).not.toBe(a);expect(mock.requests).toHaveLength(2);
});

test('拒绝授权时无分析或生成模型请求，也不创建笔记或题目',async()=>{
    const {repo,store}=await setup(),q=question(repo);await attempt(repo,q);const mock=mockProvider(()=>analysisResult());
    await expect(new WrongAnalysis(store,new KnowledgeNotes(store,()=>folder),()=>mock.provider,async()=>false,()=>false,async()=> '').run({examId:q.examId})).rejects.toThrow('取消');
    await expect(new LearningGeneration(store,()=>folder,()=>mock.provider,async()=>false,()=>false,async()=> '').draft({...config(repo),mode:'ai'})).rejects.toThrow('取消');expect(mock.requests).toHaveLength(0);expect(store.state.tasks).toHaveLength(0);
});

test('AI 题的笔记来源和知识点映射在精简分片重载后仍保留',async()=>{
    const {repo,store,adapter}=await setup(),p=await addPoint(store),mock=generationMock();
    const flow=new LearningGeneration(store,()=>folder,()=>mock.provider,async()=>true,()=>false,async()=> '');
    const id=await flow.draft({...config(repo),mode:'ai',includeFocusKnowledge:true,focusKnowledgePointIds:[p.id]});await flow.adopt(id);
    const restored=new Repository(new Storage(adapter,'two'),'ExamFlow');await restored.load();const q=restored.questions.find(q=>q.id===store.state.commits[0]!.questions[0]!.id)!;
    expect(q.knowledgePointIds).toEqual([p.id]);expect(q.extra?.learningSources).toEqual([{path:p.path,version:hash((await adapter.read(p.path)))}]);
});

test('分批出题中断后仅补剩余题目，已完成重点题不重复生成',async()=>{
    const {repo,store}=await setup(),p=await addPoint(store),mock=generationMock();let calls=0,fail=true;
    const provider:LLMProvider={id:'checkpoint',chat:async(request,signal)=>{calls++;if(calls===2&&fail)throw new Error('网络中断');return mock.provider.chat(request);}};
    const generation=new LearningGeneration(store,()=>folder,()=>provider,async()=>true,()=>false,async()=> '');
    const cfg={...config(repo),mode:'ai' as const,questionCounts:{single_choice:2},includeFocusKnowledge:true,focusQuestionCount:1,focusKnowledgePointIds:[p.id]};
    await expect(generation.draft(cfg)).rejects.toThrow('网络中断');expect(store.state.commits[0]!.questions).toHaveLength(1);const first=store.state.commits[0]!.questions[0]!.id;
    fail=false;const id=await generation.draft(cfg);expect(store.state.commits).toHaveLength(1);expect(store.state.commits[0]!.questions[0]!.id).toBe(first);expect(store.state.commits[0]!.questions).toHaveLength(2);expect(calls).toBe(3);await generation.adopt(id);
});

test('分析复用既有知识点身份，跨科记录而不重复建同概念笔记',async()=>{
    const {repo,store}=await setup(),legacy=repo.knowledge[0]!,q=question(repo);await attempt(repo,q);
    const mock=mockProvider(()=>analysisResult(legacy.id)),notes=new KnowledgeNotes(store,()=>folder),analysis=new WrongAnalysis(store,notes,()=>mock.provider,async()=>true,()=>false,async()=> '');await analyzeAndSave(analysis,{examId:q.examId});
    expect(store.state.points[0]!.id).toBe(legacy.id);
    const other={...question(repo,'案例中的隔离保证'),subjectId:'subj_case',type:'short_answer' as const,options:undefined,answer:{kind:'subjective' as const,referenceAnswer:'参考',rubric:[]}};
    await attempt(repo,other,'2026-10-21T08:00:00Z',{kind:'subjective',text:'B'});await analyzeAndSave(analysis,{examId:q.examId});expect(store.state.points).toHaveLength(1);expect(store.state.points[0]!.subjectIds).toContain('subj_case');
});

test('备份包含闭环任务和当前人工笔记内容，恢复后可继续追溯',async()=>{
    const {repo,store,adapter}=await setup(),q=question(repo);await attempt(repo,q);const mock=mockProvider(()=>analysisResult());await analyzeAndSave(new WrongAnalysis(store,new KnowledgeNotes(store,()=>folder),()=>mock.provider,async()=>true,()=>false,async()=> ''),{examId:q.examId});
    const p=store.state.points[0]!;await adapter.write(p.path,(await adapter.read(p.path))+'当前人工补充');const file=await writeBackup(repo),bundle=parseBundle(JSON.parse(await adapter.read(file)));expect(bundle.knowledgeNotes![0]!.text).toContain('当前人工补充');
    const target=await setup();await restoreBundle(target.repo,bundle,'use_backup');await target.store.load();expect(target.store.state.tasks[0]!.status).toBe('completed');expect(await target.adapter.read(p.path)).toContain('当前人工补充');
});

test('混合组卷重点选项不扩大真题批次，严格满足 AI 和真题配额',async()=>{
    const {repo,store}=await setup(),p=await addPoint(store),mock=generationMock();const real={...question(repo),source:{type:'real_exam' as const,nature:'official' as const,examYear:2020,examSession:'下'}};await repo.saveQuestion(real);
    const outside={...question(repo,'另一个年份的真题'),source:{...real.source,examYear:2021}};await repo.saveQuestion(outside);
    const flow=new LearningGeneration(store,()=>folder,()=>mock.provider,async()=>true,()=>false,async()=> '');
    const id=await flow.draft({...config(repo),mode:'mixed',questionCounts:{single_choice:2},aiQuestionCount:1,examYears:[2020],examSessions:['下'],includeFocusKnowledge:true,focusKnowledgePointIds:[p.id]});const paper=await flow.adopt(id);
    expect(paper.items.filter(i=>i.snapshot.source.type==='ai_generated')).toHaveLength(1);expect(paper.items.find(i=>i.snapshot.source.type==='real_exam')!.questionId).toBe(real.id);
});

test('临时文件清理失败不重复已提交的状态更新',async()=>{
    const {repo,adapter}=await setup(),remove=adapter.remove;adapter.remove=async(path)=>{if(path.includes('.tmp-'))throw new Error('清理失败');return remove(path);};
    await repo.storage.writeText('notes/committed.md','已提交内容');expect(await adapter.read('notes/committed.md')).toBe('已提交内容');
    await repo.storage.writeText('notes/committed.md','再次正常更新');expect(await adapter.read('notes/committed.md')).toBe('再次正常更新');
});

test('模型对笔记的人工修改能进入后续分析，人工改分后仍能重新归纳',async()=>{
    const {repo,store,adapter}=await setup(),q=question(repo),a=await attempt(repo,q),mock=mockProvider(()=>analysisResult());
    const analysis=new WrongAnalysis(store,new KnowledgeNotes(store,()=>folder),()=>mock.provider,async()=>true,()=>false,async()=> '');await analyzeAndSave(analysis,{examId:q.examId});
    const point=store.state.points[0]!;await adapter.write(point.path,(await adapter.read(point.path))+'人工补充：请关注读取快照。');
    const paper=repo.papers.find(p=>p.id===a.paperId)!;await repo.saveAttempt(adjustScore(paper,a,q.id,1,'修正评分'));
    expect(pointStatistics(store)[0]!.outcomes[0]!.ratio).toBe(1);await analyzeAndSave(analysis,{examId:q.examId});expect(mock.requests).toHaveLength(2);expect(JSON.stringify(mock.requests[1])).toContain('人工补充：请关注读取快照');
});

test('兼容 Provider 保留图片内容和用户 token 配置，主观评分维度可用于人工确认',async()=>{
    let body:Record<string,unknown>={};
    const provider=new CompatibleProvider({baseUrl:'https://example.test/v1',model:'mock',timeoutMs:1000,maxRetries:0,concurrency:1,maxTokens:1234},()=> 'test-only',async(_url,_headers,json)=>{body=JSON.parse(json);return {status:200,json:{choices:[{message:{content:JSON.stringify({suggestedPoints:1,dimensionScores:[{rubricItemId:'r1',points:1,reason:'说明完整'}],reason:'依据图示与评分维度',missingPoints:[]})}}]}};});
    const {repo}=await setup(),q={...question(repo),type:'essay' as const,options:undefined,answer:{kind:'subjective' as const,referenceAnswer:'参考答案',rubric:[{id:'r1',description:'说明',points:1}]}};
    const result=await suggestGrade(provider,q,'说明',undefined,['data:image/png;base64,AA==']);expect(result.dimensionScores[0]!.points).toBe(1);expect(body.max_tokens).toBe(1234);expect(JSON.stringify(body.messages)).toContain('image_url');expect(JSON.stringify(body)).not.toContain('test-only');
});
