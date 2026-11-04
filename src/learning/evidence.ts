import type {Repository} from '../data/repository';
import {canonicalJson,hash,localDate} from '../core';
import {confirmedScore,type AnalysisInput,type AnalysisTask,type PointRecord} from './model';
import type {LoopStore} from './store';

export function analysisInput(repo:Repository,attemptId:string,questionId:string):AnalysisInput|null {
    const a=repo.attempts.find(a=>a.id===attemptId),paper=repo.papers.find(p=>p.id===a?.paperId),q=paper?.items.find(i=>i.questionId===questionId)?.snapshot,s=a?.score?.perQuestion.find(s=>s.questionId===questionId);
    if(!a||!q||!s||!a.submittedAt||!['submitted','graded'].includes(a.status))return null;
    return {attemptId:a.id,question:q,answer:a.answers[q.id]?.answer??null,score:s,confirmed:confirmedScore(a,q,s),submittedAt:a.submittedAt};
}
export const inputHash=(input:AnalysisInput)=>hash(canonicalJson(input));
export function wrongHistory(repo:Repository,examId:string,questionId:string):AnalysisInput[]{
    return repo.attempts.filter(a=>a.examId===examId).map(a=>analysisInput(repo,a.id,questionId)).filter((v):v is AnalysisInput=>!!v&&v.confirmed&&v.score.correct!==true)
        .sort((a,b)=>a.submittedAt.localeCompare(b.submittedAt)||a.attemptId.localeCompare(b.attemptId));
}
export const historyHash=(inputs:AnalysisInput[])=>hash(canonicalJson(inputs));
export function savedIndices(task:AnalysisTask){return task.savedPointIndices??(task.status==='completed'?task.result?.points.flatMap((p,i)=>p.existingId&&task.pointIds.includes(p.existingId)?[i]:[])??[]:[]);}
export function adoptedPointIds(task:AnalysisTask){return task.savedPointIndices===undefined?task.pointIds:savedIndices(task).flatMap(i=>task.result?.points[i]?.existingId?[task.result.points[i]!.existingId!]:[]);}
export function taskStale(repo:Repository,task:AnalysisTask){const input=analysisInput(repo,task.attemptId,task.questionId);return !input||inputHash(input)!==task.inputHash
    ||(task.historyHash!==undefined&&historyHash(wrongHistory(repo,task.examId,task.questionId))!==task.historyHash);}
function bindingValid(repo:Repository,task:AnalysisTask){const input=analysisInput(repo,task.attemptId,task.questionId);return !!input&&canonicalJson(input.question)===canonicalJson(task.input.question);}
export interface Evidence {attemptId:string;questionId:string;subjectId:string;at:string;ratio:number;confirmed:boolean}
export interface PointStats {point:PointRecord;outcomes:Evidence[];mastered:boolean;wrongCount:number;repeatedWrong:number;latestAt:string;subjects:Record<string,{count:number;wrong:number}>;priority:number}
export function pointStatistics(store:Pick<LoopStore,'repo'|'state'>):PointStats[]{
    const repo=store.repo;
    return store.state.points.filter(p=>!p.detached).map(point=>{
        const outcomes:Evidence[]=[],whole:Evidence[]=[];
        const linked=new Set(store.state.tasks.filter(t=>t.status==='completed'&&bindingValid(repo,t)&&adoptedPointIds(t).includes(point.id)).map(t=>t.questionId));
        for(const a of repo.attempts){
            if(a.examId!==point.examId||!a.score||!a.submittedAt||!['graded','submitted'].includes(a.status))continue;
            const paper=repo.papers.find(p=>p.id===a.paperId);if(!paper)continue;
            for(const item of paper.items){
                const q=item.snapshot,s=a.score.perQuestion.find(s=>s.questionId===q.id);if(!s||(!q.knowledgePointIds.includes(point.id)&&!linked.has(q.id)))continue;
                whole.push({attemptId:a.id,questionId:q.id,subjectId:q.subjectId,at:a.submittedAt,ratio:s.earnedPoints/s.points,confirmed:confirmedScore(a,q,s)});
                const ids=new Set([...q.knowledgePointIds,...store.state.tasks.filter(t=>t.status==='completed'&&bindingValid(repo,t)&&t.questionId===q.id).flatMap(adoptedPointIds)]);
                let ratio:number|undefined;
                if(ids.size===1)ratio=s.earnedPoints/s.points;
                else if(q.answer.kind==='subjective'&&s.dimensionScores?.length){
                    const dimensions=q.answer.rubric.filter(r=>r.knowledgePointIds?.includes(point.id));
                    const scores=dimensions.map(r=>s.dimensionScores!.find(d=>d.rubricItemId===r.id));
                    if(dimensions.length&&scores.every(Boolean))ratio=scores.reduce((n,d)=>n+d!.points,0)/dimensions.reduce((n,r)=>n+r.points,0);
                }
                if(ratio!==undefined)outcomes.push({attemptId:a.id,questionId:q.id,subjectId:q.subjectId,at:a.submittedAt,ratio,confirmed:confirmedScore(a,q,s)});
            }
        }
        outcomes.sort((a,b)=>a.at.localeCompare(b.at)||a.attemptId.localeCompare(b.attemptId));
        const valid=outcomes.filter(e=>e.confirmed),latest=new Map<string,Evidence>();for(const e of valid)latest.set(e.questionId,e);
        const recent=[...latest.values()].sort((a,b)=>a.at.localeCompare(b.at)).slice(-3);
        const mastered=recent.length===3&&recent.every(e=>e.ratio>=0.8)&&new Set(recent.map(e=>localDate(new Date(e.at)))).size>=2;
        const confirmedWhole=whole.filter(e=>e.confirmed),wrongCount=valid.filter(e=>e.ratio<1).length,wrongByQuestion=new Map<string,number>();
        for(const e of valid.filter(e=>e.ratio<1))wrongByQuestion.set(e.questionId,(wrongByQuestion.get(e.questionId)??0)+1);
        const repeatedWrong=[...wrongByQuestion.values()].reduce((n,count)=>n+Math.max(0,count-1),0);
        const subjects:PointStats['subjects']={};for(const e of confirmedWhole){const group=subjects[e.subjectId]??={count:0,wrong:0};group.count++;if(e.ratio<1)group.wrong++;}
        const latestAt=valid.at(-1)?.at??'',days=latestAt?Math.max(0,(Date.now()-Date.parse(latestAt))/86400000):365;
        return {point,outcomes,mastered,wrongCount,repeatedWrong,latestAt,subjects,priority:(mastered?-10000:0)+repeatedWrong*100+(1-(valid.at(-1)?.ratio??0))*50+Math.min(30,days)};
    }).sort((a,b)=>b.priority-a.priority||a.point.id.localeCompare(b.point.id));
}
