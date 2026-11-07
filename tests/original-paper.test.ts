import {expect,test} from 'vitest';
import {newQuestion,seedExam} from '../src/seed';
import {clone} from '../src/core';
import {buildCorePaper} from '../src/domain/core-paper';
import {generatePaper} from '../src/domain/generator';
import {originalPaperCandidates,originalPaperKey,originalPaperQuestions} from '../src/domain/original-paper';
import {Repository} from '../src/data/repository';
import {Storage} from '../src/data/storage';
import {compactBankDocuments,decodeCompactFile} from '../src/data/compact-banks';
import {memoryAdapter} from './fixtures/memory';
import {ExamService} from '../src/services';
import {exportBundle,restoreBundle,recoverFile} from '../src/data/backup';
import type {OriginalPaperDefinition,PaperConfig,Question} from '../src/types/domain';

const definition:OriginalPaperDefinition={examId:seedExam.id,subjectId:'subj_comprehensive',examYear:2020,examSession:'上',paperName:'综合知识 A 卷',expectedQuestionCount:75};
const config:PaperConfig={examId:seedExam.id,subjectIds:['subj_comprehensive'],mode:'original',originalPaper:definition,questionCounts:{single_choice:1},durationMinutes:150,excludeRecentPapers:5,allowRepeatWithinPaper:false,seed:42};
const real=(n:number):Question=>({...newQuestion(),id:`q_original_${n}`,stem:`原卷第 ${n} 题`,reviewStatus:'approved',knowledgePointIds:[],
    source:{type:'real_exam',nature:'official',examYear:2020,examSession:'上',paperName:definition.paperName,questionNo:String(n)},generationMethod:'import'});
const pool=()=>Array.from({length:75},(_,i)=>real(75-i));
const smallConfig:PaperConfig={...config,originalPaper:{...definition,expectedQuestionCount:2}};

test('75 题乱序入库后按数值原题号全量组卷，题序与选项不受随机配额影响且快照独立',()=>{
    const questions=pool();questions[0]!.options!.reverse();
    const paper=buildCorePaper({...config,difficultyCounts:{5:1},examYears:[2025],examSessions:['下'],aiQuestionCount:9},seedExam,questions);
    expect(paper.items.map(i=>i.snapshot.source.questionNo)).toEqual(Array.from({length:75},(_,i)=>String(i+1)));
    expect(paper.items.map(i=>i.index)).toEqual(Array.from({length:75},(_,i)=>i));
    expect(paper.items[74]!.snapshot.options!.map(o=>o.key)).toEqual(['B','A']);
    expect(paper.mode).toBe('original');expect(paper.config.questionCounts).toEqual({single_choice:75});
    expect(paper.totalPoints).toBe(75);expect(paper.durationMinutes).toBe(150);
    questions[0]!.stem='修改题库';expect(paper.items[74]!.snapshot.stem).toBe('原卷第 75 题');
    expect(buildCorePaper({...config,seed:99},seedExam,pool()).items.map(i=>i.questionId)).toEqual(paper.items.map(i=>i.questionId));
});

test('同年同批次多套卷、不同科目考试及细批次严格隔离',()=>{
    const selected=[real(2),real(1)],other=real(1);
    const extras=[{...other,id:'q_other_paper',source:{...other.source,paperName:'B 卷'}},
        {...other,id:'q_other_session',source:{...other.source,examSession:'上半年上午'}},
        {...other,id:'q_other_subject',subjectId:'subj_case'},
        {...other,id:'q_other_exam',examId:'exam_other'},
        {...other,id:'q_other_year',source:{...other.source,examYear:2021}}];
    expect(buildCorePaper(smallConfig,seedExam,[...extras,...selected]).items.map(i=>i.questionId)).toEqual(['q_original_1','q_original_2']);
    expect(originalPaperCandidates([...extras,...selected])).toHaveLength(6);
    expect(originalPaperKey({...definition,examSession:'上半年'})).toBe(originalPaperKey(definition));
});

test.each([
    ['缺少原题号',undefined,'原题号须为正整数'],['字母题号','A1','原题号须为正整数'],['小题号','1-1','原题号须为正整数'],
    ['零题号','0','原题号须为正整数'],['负题号','-1','原题号须为正整数'],['小数题号','1.5','原题号须为正整数'],
    ['重复题号','01','原题号 1 重复'],['超范围','3','超过应有题数']
])('%s 会阻止原卷生成',(_name,no,message)=>{
    const second=real(2);second.source.questionNo=no;
    expect(()=>buildCorePaper(smallConfig,seedExam,[real(1),second])).toThrow(message);
});

test('中间和末尾缺题均列明，空卷也不能生成',()=>{
    expect(()=>buildCorePaper(config,seedExam,pool().filter(q=>q.source.questionNo!=='32'))).toThrow('缺少原题号：32');
    expect(()=>buildCorePaper(config,seedExam,pool().filter(q=>Number(q.source.questionNo)<=70))).toThrow('缺少原题号：71～75');
    expect(()=>buildCorePaper(config,seedExam,[])).toThrow('缺少原题号：1～75');
});

test('未审核与重复标记不能静默过滤，汇总全部问题供修复',()=>{
    const first=real(1),second=real(2);first.reviewStatus='pending_review';second.duplicateOf='q_other_paper';
    let message='';try{buildCorePaper(smallConfig,seedExam,[first,second]);}catch(e){message=(e as Error).message;}
    expect(message).toContain('尚未审核通过');expect(message).toContain('处理重复标记');expect(message).not.toContain('缺少原题号');
});

test('旧数据信息不全不猜测归属，不影响原有随机组卷',()=>{
    const q=real(1);delete q.source.paperName;
    expect(originalPaperCandidates([q])).toEqual([]);
    expect(()=>buildCorePaper(smallConfig,seedExam,[q,real(2)])).toThrow('缺少原题号：1');
    expect(buildCorePaper({...config,mode:'real'},seedExam,[q]).items).toHaveLength(1);
    expect(()=>buildCorePaper({...config,originalPaper:undefined},seedExam,[q])).toThrow('具体原卷');
});

test.each([0,-1,1.5,NaN,Infinity])('应有题数 %s 不可用于组卷',count=>{
    expect(()=>buildCorePaper({...config,originalPaper:{...definition,expectedQuestionCount:count}},seedExam,pool())).toThrow('应有题数');
});

test('主观科目与 AI 补题不能进入原卷，随机生成器不能绕过完整性校验',()=>{
    expect(()=>buildCorePaper({...config,subjectIds:['subj_case'],originalPaper:{...definition,subjectId:'subj_case'}},seedExam,[])).toThrow('客观题');
    expect(()=>buildCorePaper(config,seedExam,pool(),[real(1)])).toThrow('不能包含 AI');
    expect(()=>generatePaper(config,pool())).toThrow('完整性校验');
    expect(()=>originalPaperQuestions({...config,durationMinutes:0},seedExam,pool())).toThrow('时长');
});

test('同科目多种客观题按原序混排，沿用逐题分值',()=>{
    const second:Question={...real(2),type:'true_false',options:undefined,answer:{kind:'true_false',value:true}};
    second.scoringRule={...second.scoringRule,points:2};
    const paper=buildCorePaper(smallConfig,seedExam,[second,real(1)]);
    expect(paper.items.map(i=>i.snapshot.type)).toEqual(['single_choice','true_false']);
    expect(paper.config.questionCounts).toEqual({single_choice:1,true_false:1});expect(paper.totalPoints).toBe(3);
});

test('原卷题数持久化、服务端采用已保存值、重载后顺序和选项保持',async()=>{
    const adapter=memoryAdapter(),repo=new Repository(new Storage(adapter,'one'),'ExamFlow');await repo.load();
    const bank=repo.banks.find(b=>b.subjectId===definition.subjectId)!;await repo.saveBank({...bank,questions:[real(2),real(1)]});
    const service=new ExamService(repo,()=>{},()=>{});
    await expect(service.generateCore(smallConfig)).rejects.toThrow('保存原卷应有题数');
    await repo.saveOriginalPaper({...definition,expectedQuestionCount:2});
    const paper=await service.generateCore(config);expect(paper.items).toHaveLength(2);expect(paper.config.originalPaper!.expectedQuestionCount).toBe(2);
    const loaded=new Repository(new Storage(adapter,'two'),'ExamFlow');await loaded.load();
    expect(loaded.originalPapers).toEqual([{...definition,expectedQuestionCount:2}]);
    expect(loaded.papers[0]!.items.map(i=>i.snapshot.source.questionNo)).toEqual(['1','2']);
    expect(loaded.questions.map(q=>q.source.paperName)).toEqual([definition.paperName,definition.paperName]);
    expect(loaded.papers[0]!.items[0]!.snapshot.options).toEqual(real(1).options);
    await expect(repo.saveOriginalPaper({...definition,expectedQuestionCount:0})).rejects.toThrow();
});

test('不同原卷相同题干各自导入，同卷不同题号也不丢失，重复导入幂等',async()=>{
    const repo=new Repository(new Storage(memoryAdapter(),'one'),'ExamFlow');await repo.load();
    const first=real(1),second={...clone(first),id:'q_other_paper',source:{...first.source,paperName:'B 卷'}},third={...clone(first),id:'q_other_no',source:{...first.source,questionNo:'2'}};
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
