import {expect,test} from 'vitest';
import {newQuestion,seedExam} from '../src/seed';
import {clone} from '../src/core';
import {buildCorePaper} from '../src/domain/core-paper';
import {generatePaper} from '../src/domain/generator';
import {isOrderedRealPaper,realBatchQuestions} from '../src/domain/original-paper';
import {Repository} from '../src/data/repository';
import {Storage} from '../src/data/storage';
import {compactBankDocuments,decodeCompactFile} from '../src/data/compact-banks';
import {memoryAdapter} from './fixtures/memory';
import {ExamService} from '../src/services';
import {exportBundle,restoreBundle,recoverFile} from '../src/data/backup';
import type {OriginalPaperDefinition,PaperConfig,Question} from '../src/types/domain';

const definition:OriginalPaperDefinition={examId:seedExam.id,subjectId:'subj_comprehensive',examYear:2020,examSession:'上',paperName:'综合知识 A 卷',expectedQuestionCount:75};
const config:PaperConfig={examId:seedExam.id,subjectIds:['subj_comprehensive'],mode:'real',allQuestions:true,realExamBatch:'2020上',questionCounts:{single_choice:1},durationMinutes:150,excludeRecentPapers:5,allowRepeatWithinPaper:false,seed:42};
const real=(n:number):Question=>({...newQuestion(),id:`q_original_${n}`,stem:`原卷第 ${n} 题`,reviewStatus:'approved',knowledgePointIds:[],
    source:{type:'real_exam',nature:'official',examYear:2020,examSession:'上',questionNo:String(n)},generationMethod:'import'});
const pool=()=>Array.from({length:75},(_,i)=>real(75-i));

test('真题指定批次全部题目自动数值保序，无需原卷名称或题数配置，选项与快照独立',()=>{
    const questions=pool();questions[0]!.options!.reverse();
    const paper=buildCorePaper({...config,difficultyCounts:{5:1},aiQuestionCount:9},seedExam,questions);
    expect(paper.items.map(i=>i.snapshot.source.questionNo)).toEqual(Array.from({length:75},(_,i)=>String(i+1)));
    expect(paper.items.map(i=>i.index)).toEqual(Array.from({length:75},(_,i)=>i));
    expect(paper.items[74]!.snapshot.options!.map(o=>o.key)).toEqual(['B','A']);
    expect(paper.mode).toBe('real');expect(paper.config.questionCounts).toEqual({single_choice:75});expect(paper.config.originalPaper).toBeUndefined();
    expect(paper.totalPoints).toBe(75);expect(paper.durationMinutes).toBe(150);
    questions[0]!.stem='后来修改';expect(paper.items[74]!.snapshot.stem).toBe('原卷第 75 题');
    expect(buildCorePaper({...config,seed:99},seedExam,pool()).items.map(i=>i.questionId)).toEqual(paper.items.map(i=>i.questionId));
});

test('以界面现有批次为一套卷，不按名称和原始细批次另行拆分',()=>{
    const first=real(1),second=real(2);first.source.paperName='A 卷';second.source.paperName='B 卷';second.source.examSession='上半年上午';
    const extras=[{...real(3),id:'q_other_year',source:{...real(3).source,examYear:2021}},
        {...real(3),id:'q_other_session',source:{...real(3).source,examSession:'下'}},
        {...real(3),id:'q_other_subject',subjectId:'subj_case'},{...real(3),id:'q_other_exam',examId:'exam_other'}];
    expect(buildCorePaper(config,seedExam,[second,...extras,first]).items.map(i=>i.questionId)).toEqual([first.id,second.id]);
});

test.each([undefined,'','A1','第20题','-1','1.5','0','1-1','01'])('题号 %s 均可收入且不改写原值',no=>{
    const first=real(1),second=real(2);second.source.questionNo=no;
    const paper=buildCorePaper(config,seedExam,[first,second]);
    expect(paper.items).toHaveLength(2);
    expect(paper.items.find(i=>i.questionId===second.id)!.snapshot.source.questionNo).toBe(no);
    expect(second.source.questionNo).toBe(no);
});

test('分段数值排序、重复号全量保留，同号与无效题号按题库相对顺序稳定排列',()=>{
    const numbers=['A1','20-10','7','20-2',undefined,'20','07','20-1','19','','第20题','21','20-01','20-1-2',' 020-02 '];
    const questions=numbers.map((no,i)=>{const q=real(i+1);q.source.questionNo=no;return q;});
    const paper=buildCorePaper(config,seedExam,questions),ordered=[2,6,8,5,7,12,13,3,14,1,11,0,4,9,10];
    expect(paper.items.map(i=>i.questionId)).toEqual(ordered.map(i=>questions[i]!.id));
    expect(paper.items).toHaveLength(questions.length);expect(paper.totalPoints).toBe(questions.length);
    expect(paper.items.map(i=>i.index)).toEqual(questions.map((_,i)=>i));
    expect(paper.config.questionCounts.single_choice).toBe(questions.length);
    expect(questions.map(q=>q.source.questionNo)).toEqual(numbers);
    expect(buildCorePaper({...config,seed:900},seedExam,questions).items.map(i=>i.questionId)).toEqual(paper.items.map(i=>i.questionId));
});

test('大整数题号仍准确排序，避免数值精度损失改变先后',()=>{
    const values=['9007199254740993-10','9007199254740992','9007199254740993-2','9007199254740993'];
    const questions=values.map((no,i)=>{const q=real(i+1);q.source.questionNo=no;return q;});
    expect(buildCorePaper(config,seedExam,questions).items.map(i=>i.snapshot.source.questionNo)).toEqual([values[1],values[3],values[2],values[0]]);
});

test('开头、中间和末尾缺题均可生成；仅有分段题号也可生成，空题池仍拒绝',()=>{
    expect(buildCorePaper(config,seedExam,pool().filter(q=>q.source.questionNo!=='32')).items).toHaveLength(74);
    expect(buildCorePaper(config,seedExam,[real(2)]).items).toHaveLength(1);
    expect(buildCorePaper({...config,originalPaper:definition},seedExam,pool().filter(q=>Number(q.source.questionNo)<=70)).items).toHaveLength(70);
    const second=real(2),first=real(1);second.source.questionNo='42-2';first.source.questionNo='42-1';
    expect(buildCorePaper(config,seedExam,[second,first]).items.map(i=>i.snapshot.source.questionNo)).toEqual(['42-1','42-2']);
    expect(()=>buildCorePaper(config,seedExam,[])).toThrow('没有可用真题');
});

test('截图所示分段、重号和缺号同时存在时完整生成，保留全部题目',()=>{
    const values=['43','20-2','7','42-2','33','8','20-1','43','42-1','21','7','33','8','21','56'];
    const questions=values.map((no,i)=>{const q=real(i+1);q.source.questionNo=no;return q;});
    const paper=buildCorePaper(config,seedExam,questions);
    expect(paper.items.map(i=>i.snapshot.source.questionNo)).toEqual(['7','7','8','8','20-1','20-2','21','21','33','33','42-1','42-2','43','43','56']);
    expect(new Set(paper.items.map(i=>i.questionId)).size).toBe(questions.length);
});

test('同题号不同ID独立作答、评分和重载；同ID仍拒绝',async()=>{
    const first=real(1),second=real(2);second.source.questionNo='1';
    expect(()=>buildCorePaper(config,seedExam,[first,{...second,id:first.id}])).toThrow('题目 ID 重复');
    const adapter=memoryAdapter(),repo=new Repository(new Storage(adapter,'one'),'ExamFlow');await repo.load();
    const bank=repo.banks.find(b=>b.subjectId===definition.subjectId)!;await repo.saveBank({...bank,questions:[second,first]});
    const service=new ExamService(repo,()=>{},()=>{}),paper=await service.generateCore(config);await service.begin(paper);
    service.answer(second.id,{kind:'single_choice',optionKey:'A'});service.answer(first.id,{kind:'single_choice',optionKey:'B'});await service.flush();await service.finish();
    expect(Object.keys(service.current!.answers)).toHaveLength(2);expect(service.current!.score!.perQuestion).toHaveLength(2);
    expect(service.current!.score!.earnedPoints).toBe(1);expect(paper.totalPoints).toBe(2);
    const loaded=new Repository(new Storage(adapter,'two'),'ExamFlow');await loaded.load();
    expect(loaded.papers[0]!.items.map(i=>i.questionId)).toEqual([second.id,first.id]);
    expect(Object.keys(loaded.attempts[0]!.answers)).toHaveLength(2);
});

test('未审核、重复标记与异常题型都须阻断，不能静默排除',()=>{
    const first=real(1),second=real(2),third={...real(3),type:'essay' as const};first.reviewStatus='pending_review';second.duplicateOf='q_other';
    let message='';try{buildCorePaper(config,seedExam,[first,second,third]);}catch(e){message=(e as Error).message;}
    expect(message).toContain('尚未审核通过');expect(message).toContain('处理重复标记');expect(message).toContain('不支持的题型');
    expect(realBatchQuestions(config,[first,second,third])).toHaveLength(3);
});

test('全部批次仍随机，未勾选全部仍抽题，AI与混合不进入自动保序',()=>{
    const randomConfig={...config,realExamBatch:undefined};
    expect(isOrderedRealPaper(randomConfig)).toBe(false);
    expect(buildCorePaper(randomConfig,seedExam,pool()).items.map(i=>i.questionId)).not.toEqual(pool().reverse().map(q=>q.id));
    expect(buildCorePaper({...config,allQuestions:false},seedExam,[real(2),real(3)]).items).toHaveLength(1);
    expect(isOrderedRealPaper({...config,mode:'ai'})).toBe(false);expect(isOrderedRealPaper({...config,mode:'mixed'})).toBe(false);
    expect(isOrderedRealPaper({...randomConfig,examYears:[2020],examSessions:['上']})).toBe(true);
});

test('未知年份批次按现有分类精确取题，不与已知年份混合',()=>{
    const first=real(1);delete first.source.examYear;
    const unknown={...config,realExamBatch:'未知上',examYears:[],examSessions:['上']};
    expect(buildCorePaper(unknown,seedExam,[first,real(2)]).items.map(i=>i.questionId)).toEqual([first.id]);
});

test('保序组卷不支持主观科目和AI补题，旧独立模式不再允许新建',()=>{
    expect(()=>buildCorePaper({...config,subjectIds:['subj_case']},seedExam,[])).toThrow('客观题');
    expect(()=>buildCorePaper(config,seedExam,pool(),[real(1)])).toThrow('不能包含 AI');
    expect(()=>generatePaper(config,pool())).toThrow('保序校验');
    expect(()=>buildCorePaper({...config,mode:'original',originalPaper:definition},seedExam,pool())).toThrow('请选择真题');
    expect(()=>buildCorePaper({...config,durationMinutes:0},seedExam,pool())).toThrow('时长');
});

test('同科目多种客观题按原序混排，沿用逐题分值',()=>{
    const second:Question={...real(2),type:'true_false',options:undefined,answer:{kind:'true_false',value:true}};
    second.scoringRule={...second.scoringRule,points:2};
    const paper=buildCorePaper(config,seedExam,[second,real(1)]);
    expect(paper.items.map(i=>i.snapshot.type)).toEqual(['single_choice','true_false']);
    expect(paper.config.questionCounts).toEqual({single_choice:1,true_false:1});expect(paper.totalPoints).toBe(3);
});

test('服务无原卷配置即可生成保序真题，旧original历史重载和作答继续兼容',async()=>{
    const adapter=memoryAdapter(),repo=new Repository(new Storage(adapter,'one'),'ExamFlow');await repo.load();
    const bank=repo.banks.find(b=>b.subjectId===definition.subjectId)!;await repo.saveBank({...bank,questions:[real(2),real(1)]});
    const service=new ExamService(repo,()=>{},()=>{}),paper=await service.generateCore(config);
    expect(paper.items.map(i=>i.snapshot.source.questionNo)).toEqual(['1','2']);expect(repo.originalPapers).toEqual([]);
    const legacy={...clone(paper),id:'paper_legacy_original',mode:'original' as const,config:{...clone(paper.config),mode:'original' as const,originalPaper:definition}};
    await repo.savePaper(legacy);
    const loaded=new Repository(new Storage(adapter,'two'),'ExamFlow');await loaded.load();
    expect(loaded.papers.find(p=>p.id===legacy.id)!.mode).toBe('original');
    const reloaded=new ExamService(loaded,()=>{},()=>{});await reloaded.begin(loaded.papers.find(p=>p.id===legacy.id)!);
    expect(reloaded.current!.paperMode).toBe('original');await reloaded.abandon(reloaded.current!);
    expect((await reloaded.generate(config)).items.map(i=>i.questionId)).toEqual(paper.items.map(i=>i.questionId));
});

test('不同批次相同题干各自导入，无原卷名称的同批次不同题号也不丢失，重复导入幂等',async()=>{
    const repo=new Repository(new Storage(memoryAdapter(),'one'),'ExamFlow');await repo.load();
    const first=real(1),second={...clone(first),id:'q_other_paper',source:{...first.source,examSession:'下',paperName:'B 卷'}},third={...clone(first),id:'q_other_no',source:{...first.source,questionNo:'2'}};
    expect(await repo.importQuestions({schemaVersion:1,questions:[first,second,third]},true)).toEqual({added:3,skipped:0});
    expect(await repo.importQuestions({schemaVersion:1,questions:[first,second,third]},true)).toEqual({added:0,skipped:3});
});

test('精简题库往返保留试卷来源和原题号，选项保持原顺序',()=>{
    const bank={id:'bank_original',schemaVersion:1,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),name:'综合知识',examId:seedExam.id,subjectId:'subj_comprehensive',questions:[real(2),real(1)]};
    const file=Object.values(compactBankDocuments(bank,seedExam.subjects[0]!))[0];
    expect(decodeCompactFile(file,bank).map(q=>[q.source,q.options])).toEqual(bank.questions.map(q=>[q.source,q.options]));
});

test('原卷配置随备份恢复，冲突遵循恢复策略，旧备份无新增字段仍兼容',async()=>{
    const source=new Repository(new Storage(memoryAdapter(),'source'),'ExamFlow');await source.load();await source.saveOriginalPaper(definition);
    const bundle=exportBundle(source),target=new Repository(new Storage(memoryAdapter(),'target'),'ExamFlow');await target.load();
    await restoreBundle(target,bundle,'keep_local');expect(target.originalPapers).toEqual([definition]);
    await target.saveOriginalPaper({...definition,expectedQuestionCount:70});
    await expect(restoreBundle(target,bundle)).rejects.toThrow('原卷:');
    await restoreBundle(target,bundle,'keep_local');expect(target.originalPapers[0]!.expectedQuestionCount).toBe(70);
    await restoreBundle(target,bundle,'use_backup');expect(target.originalPapers[0]!.expectedQuestionCount).toBe(75);
    const legacy=clone(bundle);delete legacy.originalPapers;await restoreBundle(target,legacy,'keep_local');expect(target.originalPapers).toEqual([definition]);
    await target.storage.writeJson(target.path('_backup/zz-test/bundle.json'),bundle);
    expect(await recoverFile(target,target.path('config/original-papers.json'))).toEqual({schemaVersion:1,papers:[definition]});
});
