import {canonicalJson,clone,hash,id,meta,now,sameJson} from '../core';
import type {PaperConfig,LLMProvider,Question} from '../types/domain';
import {buildCorePaper,paperRequirements} from '../domain/core-paper';
import {validateQuestion} from '../domain/validation';
import {generatePaperQuestions,type GenerationKnowledge} from '../ai/paper-questions';
import type {LoopStore} from './store';
import {readStudyNotes,referenceNotes} from './notes';
import type {LearningConsent} from './analysis';
import {pointStatistics} from './evidence';
import {contentParts} from '../ui/image-content';

export class LearningGeneration {
    private drafting?:Promise<string>;
    private adopting=new Map<string,Promise<import('../types/domain').Paper>>();
    private generatedCache=new Map<string,Question[]>();
    constructor(public store:LoopStore,private folder:()=>string,private provider:()=>LLMProvider,private consent:LearningConsent,
        private supportsImages:()=>boolean,private readImage:(path:string)=>Promise<string>,private providerIdentity:()=>string=()=>this.provider().id){}
    draft(config:PaperConfig,signal?:AbortSignal){
        if(this.drafting)return this.drafting;
        this.drafting=this.prepare(clone(config),signal).finally(()=>{this.drafting=undefined;});return this.drafting;
    }
    private async prepare(config:PaperConfig,signal?:AbortSignal){
        const repo=this.store.repo,exam=repo.exams.find(e=>e.id===config.examId);if(!exam)throw new Error('考试不存在');
        const req=paperRequirements(config,exam,repo.questions);if(!req.aiCount)throw new Error('此流程仅用于包含 AI 的组卷');
        const notes=await readStudyNotes(this.store,this.folder(),exam.id,req.subject.id);
        let focusCount=0,points:GenerationKnowledge['points']=[];
        if(config.includeFocusKnowledge){
            focusCount=config.focusQuestionCount??Math.max(1,Math.ceil(req.aiCount/2));
            if(!Number.isInteger(focusCount)||focusCount<1||focusCount>req.aiCount)throw new Error('重点题数量应为 1 到本次 AI 题量的整数');
            const stats=pointStatistics(this.store).filter(s=>s.point.examId===exam.id&&s.point.subjectIds.includes(req.subject.id));
            const ids=config.focusKnowledgePointIds?.length?config.focusKnowledgePointIds:stats.filter(s=>!s.mastered&&s.wrongCount>0).slice(0,5).map(s=>s.point.id);
            if(!ids.length)throw new Error('没有可用重点知识点，请先分析错题或手动选择知识点');
            if(new Set(ids).size!==ids.length||ids.length>focusCount)throw new Error(`重点题 ${focusCount} 道不足以覆盖所选知识点，请缩减知识点或增加题量`);
            points=ids.map(id=>{const point=stats.find(s=>s.point.id===id)?.point;if(!point)throw new Error('所选知识点不在考试、科目或有效关联范围');return {id:point.id,name:point.name,meaning:point.meaning};});
            config.focusKnowledgePointIds=ids;config.focusQuestionCount=focusCount;
        }
        const references=referenceNotes(notes,[req.subject.name,config.instruction??'',...points.map(p=>`${p.name} ${p.meaning}`)].join(' '),points.map(p=>p.id),config.referenceNotePaths);
        const paths=[...new Set(references.flatMap(n=>contentParts(n.text).filter(p=>p.kind==='image').map(p=>p.path)))];
        const knowledge:GenerationKnowledge={focusCount,points,notes:references};
        const key=hash(canonicalJson({config,provider:this.providerIdentity(),folder:this.folder(),references:references.map(n=>({path:n.path,version:n.version}))}));
        const saved=this.store.state.commits.find(c=>c.key===key&&['draft','generating'].includes(c.status));if(saved?.status==='draft')return saved.id;
        if(!await this.consent('generation',exam.id,[req.subject.id],{exam:exam.name,subject:req.subject.name,count:req.aiCount,instruction:config.instruction,focusCount,points,references:references.map(n=>({path:n.path,version:n.version})),images:paths},!!paths.length))throw new Error('已取消 AI 出题');
        if(paths.length&&!this.supportsImages())throw new Error('参考笔记含图片，当前模型未声明支持图片；请更换模型或缩减参考范围');
        knowledge.images=await Promise.all(paths.map(p=>this.readImage(p)));
        const commitId=saved?.id??id('generation');
        if(!saved)await this.store.mutate(s=>{s.commits.push({id:commitId,key,config,questions:[],status:'generating',createdAt:now()});});
        try{
            const questions=await generatePaperQuestions(this.provider(),config,exam,repo.questions,signal,knowledge,async questions=>{this.generatedCache.set(commitId,questions);await this.store.mutate(s=>{s.commits.find(c=>c.id===commitId)!.questions=questions;});},this.generatedCache.get(commitId)??saved?.questions);
            await this.store.mutate(s=>{const c=s.commits.find(c=>c.id===commitId)!;c.questions=questions;c.status='draft';c.error=undefined;});return commitId;
        }catch(error){await this.store.mutate(s=>{s.commits.find(c=>c.id===commitId)!.error=error instanceof Error?error.message:'生成失败';});throw error;}
    }
    adopt(commitId:string){
        const pending=this.adopting.get(commitId);if(pending)return pending;
        const task=this.save(commitId).catch(async error=>{await this.store.mutate(s=>{const c=s.commits.find(c=>c.id===commitId);if(c)c.error=error instanceof Error?error.message:'保存失败';});throw error;}).finally(()=>this.adopting.delete(commitId));this.adopting.set(commitId,task);return task;
    }
    private async save(commitId:string){
        const repo=this.store.repo;
        let commit=this.store.state.commits.find(c=>c.id===commitId);if(!commit)throw new Error('生成结果不存在');
        if(commit.status==='generating')throw new Error('生成尚未完成，请先继续生成缺失题目');
        if(commit.status==='completed'){const saved=repo.papers.find(p=>p.id===commit!.paper?.id);if(!saved)throw new Error('试卷已删除，不能恢复已完成的提交');return saved;}
        if(!commit.paper){
            const exam=repo.exams.find(e=>e.id===commit!.config.examId);if(!exam)throw new Error('考试已移除');
            const paper=buildCorePaper(commit.config,exam,repo.questions,commit.questions);
            await this.store.mutate(s=>{const c=s.commits.find(c=>c.id===commitId)!;c.paper=paper;c.status='saving';});
            commit=this.store.state.commits.find(c=>c.id===commitId)!;
        }
        for(const q of commit.questions)validateQuestion(q,repo.exams.find(e=>e.id===q.examId),repo.knowledge.map(k=>k.id));
        const subjectId=commit.questions[0]!.subjectId;
        const existing=repo.banks.find(b=>b.subjectId===subjectId)??{...meta('bank'),name:repo.exams.find(e=>e.id===commit!.config.examId)!.subjects.find(s=>s.id===subjectId)!.name,examId:commit.config.examId,subjectId,questions:[]};
        const missing:Question[]=[];
        // Compact shards inherit timestamps from their bank; compare persisted question semantics.
        const content=(q:Question)=>({...q,createdAt:'',updatedAt:''});
        for(const q of commit.questions){const old=repo.questions.find(x=>x.id===q.id);if(old&&!sameJson(content(old),content(q)))throw new Error(`生成题 ID 已被其他内容占用：${q.id}`);if(!old)missing.push(q);}
        if(missing.length)await repo.saveBank({...existing,questions:[...existing.questions,...missing],updatedAt:now()});
        const paper=commit.paper!;
        const existingPaper=repo.papers.find(p=>p.id===paper.id);
        if(existingPaper&&!sameJson(existingPaper,paper))throw new Error('恢复试卷 ID 存在冲突');
        if(!existingPaper)await repo.savePaper(paper);
        await this.store.mutate(s=>{const c=s.commits.find(c=>c.id===commitId)!;c.status='completed';c.error=undefined;});return paper;
    }
    async recover(){
        const failed:string[]=[];
        for(const commit of this.store.state.commits.filter(c=>c.status==='saving')){try{await this.adopt(commit.id);}catch{failed.push(commit.id);}}
        return failed;
    }
}
