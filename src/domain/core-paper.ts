import type {ExamConfig,Paper,PaperConfig,Question} from '../types/domain';
import {generatePaper} from './generator';
import {subjectType,examSession} from '../data/compact-banks';
import {clone} from '../core';
import {buildOrderedRealPaper,orderedRealQuestions,isOrderedRealPaper} from './original-paper';

export function paperRequirements(config:PaperConfig,exam:ExamConfig,questions:Question[]){
    if(isOrderedRealPaper(config)){
        const result=orderedRealQuestions(config,exam,questions);
        return {subject:result.subject,type:result.questions[0]!.type,count:result.questions.length,aiCount:0,real:result.questions};
    }
    if(!['real','ai','mixed'].includes(config.mode)||config.examId!==exam.id||config.subjectIds.length!==1)throw new Error('请选择真题、AI 出题或真题+AI，以及一个有效科目');
    const subject=exam.subjects.find(s=>s.id===config.subjectIds[0]);if(!subject)throw new Error('科目不存在');
    const type=subjectType(subject.name,subject.questionTypes);
    if(config.allQuestions&&config.mode!=='real')throw new Error('仅真题模式支持全部题目');
    const count=config.allQuestions?availableRealQuestions(config,exam,questions).length:Object.values(config.questionCounts).reduce((n,c)=>n+(c??0),0);
    if(!Number.isInteger(count)||count<1||(!config.allQuestions&&count>100)||Object.entries(config.questionCounts).some(([key,value])=>value&&key!==type))throw new Error(config.allQuestions?'当前范围没有可用真题':'题量为 1–100 的整数，题型必须与科目一致');
    if(!Number.isFinite(config.durationMinutes)||config.durationMinutes<=0)throw new Error('时长必须大于零');
    const aiCount=config.mode==='ai'?count:config.mode==='real'?0:config.aiQuestionCount??Math.floor(count/2);
    if(!Number.isInteger(aiCount)||aiCount<0||aiCount>count||(config.mode==='mixed'&&(aiCount===0||aiCount===count)))throw new Error('真题+AI 必须同时包含真题和 AI 题，AI 题量应小于总题量且至少为 1');
    const normalize=(q:Question)=>type==='short_answer'&&q.type==='case_analysis'?{...clone(q),type:'short_answer' as const}:q;
    const pool=questions.filter(q=>q.examId===exam.id&&q.subjectId===subject.id&&q.reviewStatus==='approved'&&!q.duplicateOf).map(normalize).filter(q=>q.type===type);
    const real=pool.filter(q=>q.source.type==='real_exam'&&(!config.realExamBatch||`${q.source.examYear??'未知'}${examSession(q.source)}`===config.realExamBatch)&&(!config.examYears?.length||config.examYears.includes(q.source.examYear??-1))&&(!config.examSessions?.length||config.examSessions.includes(examSession(q.source))));
    if(real.length<count-aiCount)throw new Error(`真题需要 ${count-aiCount} 道，当前范围可用 ${real.length} 道`);
    return {subject,type,count,aiCount,real};
}
export function availableRealQuestions(config:Pick<PaperConfig,'examId'|'subjectIds'|'examYears'|'examSessions'|'realExamBatch'>,exam:ExamConfig,questions:Question[]){
    const subject=exam.subjects.find(s=>s.id===config.subjectIds[0]);if(!subject)return [];
    const type=subjectType(subject.name,subject.questionTypes);
    return questions.filter(q=>q.examId===config.examId&&q.subjectId===subject.id&&q.reviewStatus==='approved'&&!q.duplicateOf&&q.source.type==='real_exam'
        &&(q.type===type||(type==='short_answer'&&q.type==='case_analysis'))&&(!config.examYears?.length||config.examYears.includes(q.source.examYear??-1))
        &&(!config.examSessions?.length||config.examSessions.includes(examSession(q.source)))
        &&(!config.realExamBatch||`${q.source.examYear??'未知'}${examSession(q.source)}`===config.realExamBatch));
}
export function buildCorePaper(config:PaperConfig,exam:ExamConfig,questions:Question[],generated:Question[]=[]):Paper {
    if(isOrderedRealPaper(config)){
        if(generated.length)throw new Error('保序组卷不能包含 AI 补题');
        return buildOrderedRealPaper(config,exam,questions);
    }
    const req=paperRequirements(config,exam,questions),seed=config.seed??crypto.getRandomValues(new Uint32Array(1))[0]!;
    if(generated.length!==req.aiCount||new Set(generated.map(q=>q.id)).size!==generated.length||generated.some(q=>q.examId!==exam.id||q.subjectId!==req.subject.id||q.type!==req.type||q.source.type!=='ai_generated'||q.reviewStatus!=='approved'))throw new Error('AI 题量、题型、来源或审核状态与配置不一致');
    const base={...config,mode:'syllabus_mock' as const,seed,questionCounts:{[req.type]:req.count-req.aiCount},excludeRecentPapers:0};
    const real=req.count>req.aiCount?generatePaper(base,req.real).paper!.items.map(i=>i.snapshot):[];
    // The real subset has already satisfied its batch constraints; AI questions have no exam year.
    const paper=generatePaper({...base,examYears:[],examSessions:[],questionCounts:{[req.type]:req.count}},[...real,...generated]).paper;
    if(!paper)throw new Error('组卷配额未满足');
    const names={real:'真题',ai:'AI出题',mixed:'真题+AI'};
    paper.mode=config.mode;paper.config={...clone(config),questionCounts:{[req.type]:req.count}};paper.title=`${req.subject.name} · ${names[config.mode as keyof typeof names]} · ${new Date().toLocaleString()}`;
    paper.generationMethod=req.aiCount?'ai':'rule';return paper;
}
