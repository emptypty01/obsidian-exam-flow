import type {ExamConfig,OriginalPaperRef,Paper,PaperConfig,Question} from '../types/domain';
import {clone,meta,round} from '../core';
import {examSession} from '../data/compact-banks';

/** 保留上午、下午等细批次；仅统一明确等价的上下半年写法。 */
export function originalSession(value?:string):string {
    const text=value?.trim()??'';
    return ['上','上半年'].includes(text)?'上':['下','下半年'].includes(text)?'下':text;
}

export function originalPaperKey(ref:OriginalPaperRef):string {
    return JSON.stringify([ref.examId,ref.subjectId,ref.examYear,originalSession(ref.examSession),ref.paperName.trim()]);
}

/** 与真题界面使用同一分类，不按原卷名称或细批次重新分组。 */
export function realBatchName(q:Question):string {
    return `${q.source.examYear??'未知'}${examSession(q.source)}`;
}

export function isOrderedRealPaper(config:Pick<PaperConfig,'mode'|'allQuestions'|'realExamBatch'|'examYears'|'examSessions'>):boolean {
    return config.mode==='real'&&config.allQuestions===true&&!!(config.realExamBatch
        ||(config.examYears?.length===1&&config.examSessions?.length===1));
}

export function realBatchQuestions(config:Pick<PaperConfig,'examId'|'subjectIds'|'realExamBatch'|'examYears'|'examSessions'>,questions:Question[]):Question[] {
    return questions.filter(q=>q.examId===config.examId&&q.subjectId===config.subjectIds[0]&&q.source.type==='real_exam'
        &&(config.realExamBatch?realBatchName(q)===config.realExamBatch:
            (!config.examYears?.length||config.examYears.includes(q.source.examYear??-1))
            &&(!config.examSessions?.length||config.examSessions.includes(examSession(q.source)))));
}

function questionNumberParts(value?:string):bigint[]|undefined {
    const text=value?.trim()??'';
    return /^\d+(?:-\d+)*$/.test(text)?text.split('-').map(part=>BigInt(part)):undefined;
}

/** 数字段逐级比较；同号及无法解析的题号分别保持题库原相对顺序。 */
function sortByQuestionNumber(questions:Question[]):Question[] {
    return questions.map((q,index)=>({q,index,parts:questionNumberParts(q.source.questionNo)})).sort((a,b)=>{
        if(!a.parts||!b.parts)return a.parts?-1:b.parts?1:a.index-b.index;
        for(let i=0;i<Math.min(a.parts.length,b.parts.length);i++){
            const left=a.parts[i]!,right=b.parts[i]!;
            if(left!==right)return left<right?-1:1;
        }
        return a.parts.length-b.parts.length||a.index-b.index;
    }).map(item=>item.q);
}

export function orderedRealQuestions(config:PaperConfig,exam:ExamConfig,questions:Question[]) {
    const subject=exam.subjects.find(s=>s.id===config.subjectIds[0]);
    if(config.examId!==exam.id||config.subjectIds.length!==1||!subject)throw new Error('请选择一个有效考试和科目');
    if(!isOrderedRealPaper(config))throw new Error('保序组卷需要选择真题、具体批次并勾选全部题目');
    if(!Number.isFinite(config.durationMinutes)||config.durationMinutes<=0)throw new Error('时长必须大于零');
    if(subject.name.includes('案例')||subject.name.includes('论文')||subject.questionTypes.some(t=>['case_analysis','short_answer','essay'].includes(t)))throw new Error('指定批次全部题目保序暂仅支持客观题科目');
    const pool=realBatchQuestions(config,questions);
    if(!pool.length)throw new Error('当前范围没有可用真题');
    const issues:string[]=[],ids=new Set<string>();
    for(const q of pool){
        const label=`题目 ${q.source.questionNo??'未编号'}（${q.id}）`;
        if(ids.has(q.id))issues.push(`${label}：题目 ID 重复`);ids.add(q.id);
        if(!['single_choice','multiple_choice','true_false','fill_blank'].includes(q.type)||!subject.questionTypes.includes(q.type))issues.push(`${label}：不支持的题型`);
        if(q.reviewStatus!=='approved')issues.push(`${label}：尚未审核通过`);
        if(q.duplicateOf)issues.push(`${label}：请先核对并处理重复标记`);
    }
    if(issues.length)throw new Error(`批次题目无法保序组卷，请先修复：\n${issues.join('\n')}`);
    return {subject,questions:sortByQuestionNumber(pool)};
}

export function buildOrderedRealPaper(config:PaperConfig,exam:ExamConfig,questions:Question[]):Paper {
    const result=orderedRealQuestions(config,exam,questions),counts:PaperConfig['questionCounts']={};
    for(const q of result.questions)counts[q.type]=(counts[q.type]??0)+1;
    const {originalPaper,...current}=config;
    return {...meta('paper'),title:`${result.subject.name} · 真题 · ${config.realExamBatch??`${config.examYears![0]}${config.examSessions![0]}`} · 原序`,
        examId:exam.id,subjectIds:[result.subject.id],mode:'real',config:clone({...current,allQuestions:true,questionCounts:counts}),
        seed:config.seed??crypto.getRandomValues(new Uint32Array(1))[0]!,
        items:result.questions.map((q,index)=>({index,questionId:q.id,questionVersion:q.version,snapshot:clone(q),points:q.scoringRule.points})),
        totalPoints:round(result.questions.reduce((n,q)=>n+q.scoringRule.points,0)),durationMinutes:config.durationMinutes,generationMethod:'rule'};
}
