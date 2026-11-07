import {test,expect} from 'vitest';
import {Repository} from '../src/data/repository';
import {Storage} from '../src/data/storage';
import {memoryAdapter} from './fixtures/memory';
import {LoopStore} from '../src/learning/store';
import {WrongAnalysis} from '../src/learning/analysis';
import {KnowledgeNotes} from '../src/learning/notes';
import {taskStale,savedIndices,pointStatistics,adoptedPointIds} from '../src/learning/evidence';
import {buildCorePaper,availableRealQuestions} from '../src/domain/core-paper';
import {startAttempt,saveAnswer,submitAttempt,adjustScore} from '../src/domain/attempt';
import {wrongQuestions} from '../src/domain/stats';
import {newQuestion} from '../src/seed';
import {meta,clone} from '../src/core';
import type {PaperConfig,Question,LLMProvider,ChatRequest} from '../src/types/domain';

async function setup(){
    const adapter=memoryAdapter(),repo=new Repository(new Storage(adapter,'optimization-test'),'ExamFlow');await repo.load();await repo.migrateBanks();
    const store=new LoopStore(repo);await store.load();
    const q:Question={...newQuestion(),...meta('q'),examId:repo.exams[0]!.id,subjectId:'subj_comprehensive',stem:'事务隔离机制如何约束读取行为？',knowledgePointIds:[],source:{type:'real_exam',nature:'official',examYear:2026,examSession:'上'},reviewStatus:'approved',generationMethod:'import'};
    const config:PaperConfig={examId:q.examId,subjectIds:[q.subjectId],mode:'real',questionCounts:{single_choice:1},durationMinutes:30,excludeRecentPapers:0,allowRepeatWithinPaper:false};
    const requests:ChatRequest[]=[];let fail=false;
    const provider:LLMProvider={id:'mock',chat:async request=>{requests.push(request);if(fail)throw new Error('模拟请求失败');return {model:'mock',latencyMs:1,content:JSON.stringify({summary:'结合历次错误，区分可见性与并发边界。',points:['事务隔离','并发控制'].map(name=>({name,meaning:`${name}的含义`,explanation:'正确思路：先核对并发条件。',advice:'比较保证与限制。',reason:'confusion',evidence:'B',uncertain:false}))})};}};
    const notes=new KnowledgeNotes(store,()=> '笔记/易错知识点'),analysis=new WrongAnalysis(store,notes,()=>provider,async()=>true,()=>false,async()=> '');
    async function wrong(question=q,date='2026-11-01T08:00:00Z'){
        const paper=buildCorePaper({...config,subjectIds:[question.subjectId],questionCounts:{[question.type]:1}},repo.exams[0]!,[question]);await repo.savePaper(paper);
        const a=startAttempt(paper,[],new Date(date)),done=submitAttempt(paper,saveAnswer(a,question.id,{kind:'single_choice',optionKey:'B'},new Date(Date.parse(date)+1000)),new Date(Date.parse(date)+2000));await repo.saveAttempt(done);return done;
    }
    return {adapter,repo,store,q,config,requests,analysis,notes,wrong,setFail:(value:boolean)=>{fail=value;}};
}
test('全部批次真题超过100且严格限制科目、审核、去重及来源',async()=>{
    const {repo,q,config}=await setup(),pool=Array.from({length:125},(_,i)=>({...clone(q),id:`q_all_${i}`}));
    const excluded:Question[]=[{...q,id:'q_other_session',source:{...q.source,examSession:'下'}},{...q,id:'q_draft',reviewStatus:'draft'},
        {...q,id:'q_duplicate',duplicateOf:pool[0]!.id},{...q,id:'q_ai',source:{type:'ai_generated',nature:'unknown'}},{...q,id:'q_subject',subjectId:'subj_case'}];
    const cfg={...config,allQuestions:true};
    const selected=[...pool,...excluded.filter(q=>q.id!=='q_other_session')];
    expect(availableRealQuestions(cfg,repo.exams[0]!,selected)).toHaveLength(125);
    const paper=buildCorePaper(cfg,repo.exams[0]!,selected);expect(paper.items).toHaveLength(125);expect(paper.config.questionCounts.single_choice).toBe(125);
    expect(new Set(paper.items.map(i=>i.questionId)).size).toBe(125);
    expect(()=>buildCorePaper({...config,questionCounts:{single_choice:125}},repo.exams[0]!,pool)).toThrow('1–100');
    expect(()=>buildCorePaper({...cfg,examYears:[2025]},repo.exams[0]!,pool)).toThrow('没有可用真题');
    expect(()=>buildCorePaper({...cfg,mode:'ai'},repo.exams[0]!,pool)).toThrow('仅真题');
    expect(()=>buildCorePaper({...cfg,mode:'mixed'},repo.exams[0]!,pool)).toThrow('仅真题');
});
test('单题综合历次错误，分析不创建知识点或笔记，重启可查看且不重复调用',async()=>{
    const {repo,store,q,analysis,requests,wrong,adapter}=await setup();await wrong();await wrong(q,'2026-11-02T08:00:00Z');const other={...q,...meta('q')};await wrong(other);
    expect(await analysis.run({examId:q.examId,questionId:q.id})).toEqual({completed:1,skipped:0,failed:0});
    expect(store.state.tasks).toHaveLength(1);expect(store.state.tasks[0]!.history).toHaveLength(2);expect(store.state.tasks[0]!.status).toBe('generated');
    expect(store.state.points).toHaveLength(0);expect(repo.knowledge.filter(k=>k.tags.includes('错题分析'))).toHaveLength(0);expect(await adapter.exists('笔记')).toBe(false);
    expect(JSON.stringify(requests)).toContain('history');
    const loaded=new LoopStore(repo);await loaded.load();expect(loaded.state.tasks[0]!.result?.points).toHaveLength(2);
    expect((await analysis.run({examId:q.examId,questionId:q.id})).skipped).toBe(1);expect(requests).toHaveLength(1);
});
test('两个批量范围均只生成结果，每题调用一次并限制本卷或科目',async()=>{
    const {repo,store,q,analysis,wrong}=await setup();const a=await wrong();await wrong(q,'2026-11-02T08:00:00Z');const other={...q,...meta('q')};await wrong(other);
    expect((await analysis.run({examId:q.examId,attemptId:a.id})).completed).toBe(1);
    expect(store.state.tasks[0]!.history).toHaveLength(2);expect(store.state.points).toHaveLength(0);
    await analysis.run({examId:q.examId,subjectId:q.subjectId});expect(store.state.points).toHaveLength(0);expect(repo.knowledge.filter(k=>k.tags.includes('错题分析'))).toHaveLength(0);
    expect(store.state.tasks.filter(t=>t.questionId===other.id)).toHaveLength(1);
});
test('逐项保存及并发重复保存幂等，未选择的知识点不参与掌握统计',async()=>{
    const {repo,store,q,analysis,wrong}=await setup();await wrong();await analysis.run({examId:q.examId});const task=store.state.tasks[0]!;
    await Promise.all([analysis.save(task.id,[1]),analysis.save(task.id,[1])]);
    expect(store.state.points).toHaveLength(1);expect(repo.knowledge.filter(k=>k.tags.includes('错题分析'))).toHaveLength(1);expect(store.state.revisions).toHaveLength(1);expect(savedIndices(store.state.tasks[0]!)).toEqual([1]);
    expect(pointStatistics(store)).toHaveLength(1);expect(pointStatistics(store)[0]!.wrongCount).toBe(1);
    const loaded=new LoopStore(repo);await loaded.load();expect(savedIndices(loaded.state.tasks[0]!)).toEqual([1]);
    await analysis.save(task.id,[0,1]);expect(store.state.points).toHaveLength(2);expect(store.state.revisions).toHaveLength(2);
    await expect(analysis.save(task.id,[10])).rejects.toThrow('有效知识点');
});
test('重新分析失败保留旧结果，成功的新结果不会自动改写已保存笔记',async()=>{
    const {repo,store,q,analysis,wrong,setFail}=await setup();await wrong();await analysis.run({examId:q.examId});const old=store.state.tasks[0]!;await analysis.save(old.id,[0]);
    const path=store.state.points[0]!.path,before=await repo.storage.readText(path);
    const previous=clone(store.state.tasks[0]!.result);setFail(true);expect((await analysis.run({examId:q.examId,questionId:q.id,force:true})).failed).toBe(1);expect(store.state.tasks[0]!.result).toEqual(previous);
    setFail(false);await analysis.run({examId:q.examId,questionId:q.id,force:true});expect(store.state.tasks.at(-1)!.status).toBe('generated');expect(await repo.storage.readText(path)).toBe(before);expect(store.state.revisions).toHaveLength(1);
});
test('新增错误或修改历史评分使分析过期，过期结果不能写知识点',async()=>{
    const {repo,store,q,analysis,wrong}=await setup();const a=await wrong();await analysis.run({examId:q.examId});const task=store.state.tasks[0]!;
    await wrong(q,'2026-11-02T08:00:00Z');expect(taskStale(repo,task)).toBe(true);await expect(analysis.save(task.id,[0])).rejects.toThrow('依据已变更');
    await analysis.run({examId:q.examId});const latest=store.state.tasks.at(-1)!;await repo.saveAttempt(adjustScore(repo.papers.find(p=>p.id===a.paperId)!,a,q.id,1,'修正'));
    expect(taskStale(repo,latest)).toBe(true);expect(store.state.points).toHaveLength(0);
});
test('旧分析任务可加载且已保存状态兼容，删除试卷重算错题并保留笔记',async()=>{
    const {repo,store,q,analysis,wrong}=await setup();const a=await wrong();await analysis.run({examId:q.examId});await analysis.save(store.state.tasks[0]!.id,[0]);
    await store.mutate(s=>{delete s.tasks[0]!.history;delete s.tasks[0]!.historyHash;delete s.tasks[0]!.savedPointIndices;});
    const loaded=new LoopStore(repo);await loaded.load();expect(savedIndices(loaded.state.tasks[0]!)).toEqual([0]);
    const path=store.state.points[0]!.path;expect(wrongQuestions(repo.attempts,repo.papers,{})).toHaveLength(1);await repo.deletePaper(a.paperId);
    expect(wrongQuestions(repo.attempts,repo.papers,{})).toHaveLength(0);expect(await repo.storage.readText(path)).toContain('人工补充');
});
test('部分保存失败可继续且已成功项不重写，撤销后可再次主动保存',async()=>{
    const {store,q,analysis,notes,wrong}=await setup();await wrong();await analysis.run({examId:q.examId});const task=store.state.tasks[0]!;
    const update=notes.update.bind(notes);let fail=true;notes.update=async(pointId,taskId)=>{if(fail&&store.state.points.find(p=>p.id===pointId)?.name==='并发控制')throw new Error('模拟笔记写入失败');return update(pointId,taskId);};
    await expect(analysis.save(task.id,[0,1])).rejects.toThrow('笔记写入失败');expect(savedIndices(store.state.tasks[0]!)).toEqual([0]);expect(adoptedPointIds(store.state.tasks[0]!)).toHaveLength(1);
    fail=false;await analysis.save(task.id,[0,1]);expect(store.state.revisions).toHaveLength(2);expect(savedIndices(store.state.tasks[0]!)).toEqual([0,1]);
    const latest=store.state.revisions.at(-1)!;await notes.undo(latest.id);expect(savedIndices(store.state.tasks[0]!)).toEqual([0]);
    await analysis.save(task.id,[1]);expect(savedIndices(store.state.tasks[0]!)).toEqual([0,1]);
});
test('旧失败任务中预登记的知识点不被误判为已保存',async()=>{
    const {store,q,analysis,wrong}=await setup();await wrong();await analysis.run({examId:q.examId});await analysis.save(store.state.tasks[0]!.id,[0]);
    const legacy=clone(store.state.tasks[0]!);delete legacy.savedPointIndices;legacy.status='failed';expect(savedIndices(legacy)).toEqual([]);legacy.status='generated';expect(savedIndices(legacy)).toEqual([]);
});
test('历史快照含图片时分析与重试均发送图片，文字快照不掩盖历史图片',async()=>{
    const {repo,store,q,wrong}=await setup();await wrong({...q,stem:q.stem+' ![[附件/历史图.png]]'});await wrong(q,'2026-11-02T08:00:00Z');
    const requests:ChatRequest[]=[],grants:boolean[]=[];let fail=true;
    const provider:LLMProvider={id:'mock-images',chat:async request=>{requests.push(request);if(fail)throw new Error('模拟网络失败');return {content:JSON.stringify({summary:'历史图示分析',points:[{name:'图示隔离',meaning:'含义',explanation:'说明',advice:'建议',reason:'confusion',evidence:'B',uncertain:false}]}),model:'mock',latencyMs:1};}};
    const analysis=new WrongAnalysis(store,new KnowledgeNotes(store,()=> '笔记/易错知识点'),()=>provider,async(_p,_e,_s,_data,images)=>{grants.push(images);return true;},()=>true,async()=> 'data:image/png;base64,AA==');
    await analysis.run({examId:q.examId,questionId:q.id});fail=false;await analysis.retry(store.state.tasks[0]!.id);
    expect(grants).toEqual([true,true]);expect(JSON.stringify(requests[1])).toContain('image_url');expect(store.state.tasks[0]!.status).toBe('generated');expect(store.state.points).toHaveLength(0);
});
