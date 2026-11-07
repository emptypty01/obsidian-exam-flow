import type {ExamConfig,OriginalPaperRef,Paper,PaperConfig,Question} from '../types/domain';
import {clone,meta,round} from '../core';

/** 保留上午、下午等细批次；仅统一明确等价的上下半年写法。 */
export function originalSession(value?:string):string {
    const text=value?.trim()??'';
    return ['上','上半年'].includes(text)?'上':['下','下半年'].includes(text)?'下':text;
}

export function originalPaperKey(ref:OriginalPaperRef):string {
    return JSON.stringify([ref.examId,ref.subjectId,ref.examYear,originalSession(ref.examSession),ref.paperName.trim()]);
}

export function questionOriginalRef(q:Question):OriginalPaperRef|undefined {
    const {examYear,paperName}=q.source,session=originalSession(q.source.examSession);
    if(q.source.type!=='real_exam'||!Number.isSafeInteger(examYear)||examYear!<=0||!paperName?.trim()||!session||session==='批次未知')return;
    return {examId:q.examId,subjectId:q.subjectId,examYear:examYear!,examSession:session,paperName:paperName.trim()};
}

export function originalPaperCandidates(questions:Question[]):OriginalPaperRef[] {
    const refs=new Map<string,OriginalPaperRef>();
    for(const q of questions){const ref=questionOriginalRef(q);if(ref)refs.set(originalPaperKey(ref),ref);}
    return [...refs.values()].sort((a,b)=>b.examYear-a.examYear||a.examSession.localeCompare(b.examSession)||a.paperName.localeCompare(b.paperName));
}

export function originalPaperQuestions(config:PaperConfig,exam:ExamConfig,questions:Question[]) {
    const ref=config.originalPaper,subject=exam.subjects.find(s=>s.id===config.subjectIds[0]);
    if(config.examId!==exam.id||config.subjectIds.length!==1||!subject)throw new Error('请选择一个有效考试和科目');
    if(!ref||ref.examId!==exam.id||ref.subjectId!==subject.id||!Number.isSafeInteger(ref.examYear)||ref.examYear<=0
        ||!originalSession(ref.examSession)||originalSession(ref.examSession)==='批次未知'||!ref.paperName.trim())throw new Error('请选择年份、批次、科目及具体原卷；信息不足时请先补齐题目来源');
    if(!Number.isSafeInteger(ref.expectedQuestionCount)||ref.expectedQuestionCount<1)throw new Error('请先填写并保存原卷应有题数');
    if(!Number.isFinite(config.durationMinutes)||config.durationMinutes<=0)throw new Error('时长必须大于零');
    if(subject.name.includes('案例')||subject.name.includes('论文')||subject.questionTypes.some(t=>['case_analysis','short_answer','essay'].includes(t)))throw new Error('原卷组卷暂仅支持连续整数题号的客观题科目');
    const key=originalPaperKey(ref),pool=questions.filter(q=>{const source=questionOriginalRef(q);return source&&originalPaperKey(source)===key;});
    const issues:string[]=[],numbers=new Map<number,Question>();
    const ids=new Set<string>();
    for(const q of pool){
        const label=`题目 ${q.source.questionNo??'未编号'}（${q.id}）`;
        if(ids.has(q.id))issues.push(`${label}：题目 ID 重复`);ids.add(q.id);
        if(!['single_choice','multiple_choice','true_false','fill_blank'].includes(q.type)||!subject.questionTypes.includes(q.type))issues.push(`${label}：不支持的题型`);
        if(q.reviewStatus!=='approved')issues.push(`${label}：尚未审核通过`);
        if(q.duplicateOf)issues.push(`${label}：请先核对并处理重复标记`);
        const text=q.source.questionNo?.trim()??'',no=Number(text);
        if(!/^\d+$/.test(text)||!Number.isSafeInteger(no)||no<1){issues.push(`${label}：原题号须为正整数`);continue;}
        if(numbers.has(no))issues.push(`原题号 ${no} 重复：${numbers.get(no)!.id}、${q.id}`);else numbers.set(no,q);
        if(no>ref.expectedQuestionCount)issues.push(`原题号 ${no} 超过应有题数 ${ref.expectedQuestionCount}`);
    }
    // 从已有题号计算缺失区间，避免因错误录入巨大题数而分配巨大数组。
    const sorted=[...numbers.keys()].filter(n=>n<=ref.expectedQuestionCount).sort((a,b)=>a-b),missing:string[]=[];
    let next=1;
    for(const no of sorted){if(no>next)missing.push(no-next===1?String(next):`${next}～${no-1}`);next=no+1;}
    if(next<=ref.expectedQuestionCount)missing.push(next===ref.expectedQuestionCount?String(next):`${next}～${ref.expectedQuestionCount}`);
    if(missing.length)issues.push(`缺少原题号：${missing.join('、')}`);
    if(pool.length!==ref.expectedQuestionCount)issues.push(`原卷应有 ${ref.expectedQuestionCount} 题，当前归属本卷 ${pool.length} 题`);
    if(issues.length)throw new Error(`原卷不完整或状态异常，请先修复：\n${issues.join('\n')}`);
    return {subject,questions:[...numbers.entries()].sort(([a],[b])=>a-b).map(([,q])=>q)};
}

export function buildOriginalPaper(config:PaperConfig,exam:ExamConfig,questions:Question[]):Paper {
    const result=originalPaperQuestions(config,exam,questions),counts:PaperConfig['questionCounts']={};
    for(const q of result.questions)counts[q.type]=(counts[q.type]??0)+1;
    return {...meta('paper'),title:`${result.subject.name} · 原卷 · ${config.originalPaper!.examYear}${originalSession(config.originalPaper!.examSession)} · ${config.originalPaper!.paperName}`,
        examId:exam.id,subjectIds:[result.subject.id],mode:'original',config:clone({...config,allQuestions:true,questionCounts:counts}),
        seed:config.seed??crypto.getRandomValues(new Uint32Array(1))[0]!,
        items:result.questions.map((q,index)=>({index,questionId:q.id,questionVersion:q.version,snapshot:clone(q),points:q.scoringRule.points})),
        totalPoints:round(result.questions.reduce((n,q)=>n+q.scoringRule.points,0)),durationMinutes:config.durationMinutes,generationMethod:'rule'};
}
