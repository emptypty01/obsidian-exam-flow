import {hash,id,now} from '../core';
import {safePath} from '../data/storage';
import type {LoopStore} from './store';
import type {PointRecord,AnalysisTask} from './model';
import {reasons} from './model';
import {pointStatistics,taskStale,adoptedPointIds,savedIndices} from './evidence';

export const AI_START='<!-- examflow:ai:start -->',AI_END='<!-- examflow:ai:end -->';
export interface StudyNote {path:string;text:string;version:string;pointId?:string;examId?:string;subjectIds:string[]}
export function aiSection(text:string){
    const start=text.indexOf(AI_START),end=text.indexOf(AI_END);
    if(start<0||end<start||text.indexOf(AI_START,start+1)>=0||text.indexOf(AI_END,end+1)>=0)return null;
    return {start,end:end+AI_END.length,body:text.slice(start+AI_START.length,end).trim()};
}
function frontMatter(text:string){return text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1]??'';}
export function managedId(text:string){return frontMatter(text).match(/^examflow_id:\s*(kp_[\w-]+)\s*$/m)?.[1];}
export const inside=(path:string,folder:string)=>path.startsWith(safePath(folder)+'/');
export async function markdownPaths(store:LoopStore,folder:string):Promise<string[]>{
    const root=safePath(folder),adapter=store.repo.storage.adapter,result:string[]=[];
    const visit=async(path:string)=>{
        if(!await adapter.exists(path))return;
        const list=await adapter.list(path);
        for(const file of list.files){safePath(file);if(!inside(file,root))throw new Error('资料路径越出配置目录');if(file.endsWith('.md')&&!file.includes('.conflict-')&&!file.includes('.tmp-'))result.push(file);}
        for(const child of list.folders){safePath(child);if(!inside(child,root))throw new Error('资料目录越出配置目录');if(!child.split('/').at(-1)!.startsWith('.'))await visit(child);}
    };
    await visit(root);return result.sort();
}
export async function readStudyNotes(store:LoopStore,folder:string,examId:string,subjectId:string):Promise<StudyNote[]>{
    const notes:StudyNote[]=[],seen=new Set<string>();
    for(const path of await markdownPaths(store,folder)){
        const text=await store.repo.storage.readText(path);if(text===null)continue;
        const pointId=managedId(text),point=store.state.points.find(p=>p.id===pointId);
        if(pointId){if(seen.has(pointId))throw new Error(`知识点标识重复，请保留唯一笔记：${pointId}`);seen.add(pointId);}
        if(point&&point.path!==path)await store.mutate(s=>{s.points.find(p=>p.id===point.id)!.path=path;for(const r of s.revisions.filter(r=>r.pointId===point.id))r.path=path;});
        if(point?.detached||point&&point.examId!==examId)continue;
        // Handwritten notes can optionally constrain exam/subject in their frontmatter.
        const declaredExam=frontMatter(text).match(/^examflow_exam:\s*([\w-]+)\s*$/m)?.[1];
        if(declaredExam&&declaredExam!==examId)continue;
        const subjectIds=point?.subjectIds??(frontMatter(text).match(/^examflow_subjects:\s*\[([^\]]*)\]/m)?.[1]?.split(',').map(s=>s.trim().replace(/["']/g,''))??[]);
        if(subjectIds.length&&!subjectIds.includes(subjectId))continue;
        notes.push({path,text,version:hash(text),pointId,examId:point?.examId??declaredExam,subjectIds});
    }
    return notes;
}
export function referenceNotes(notes:StudyNote[],query:string,requiredIds:string[],explicitPaths?:string[]){
    const terms=[...new Set((query.toLowerCase().match(/[a-z0-9_]{2,}|[\u4e00-\u9fff]{2,}/g)??[]).flatMap(t=>/^[\u4e00-\u9fff]+$/.test(t)?Array.from({length:t.length-1},(_,i)=>t.slice(i,i+2)):[t]))];
    const selected=explicitPaths?.length?notes.filter(n=>explicitPaths.includes(n.path)):notes.map(n=>({n,score:terms.reduce((v,t)=>v+(n.text.toLowerCase().includes(t)?1:0)+(n.path.toLowerCase().includes(t)?3:0),0)})).filter(v=>v.score>0).sort((a,b)=>b.score-a.score||a.n.path.localeCompare(b.n.path)).slice(0,6).map(v=>v.n);
    for(const pointId of requiredIds){const note=notes.find(n=>n.pointId===pointId);if(!note)throw new Error(`所选知识点笔记缺失或不在当前科目/配置范围：${pointId}`);if(!selected.some(n=>n.path===note.path))selected.push(note);}
    if(explicitPaths?.some(p=>!notes.some(n=>n.path===p)))throw new Error('参考笔记已移走或不在当前授权范围');
    if(selected.reduce((n,note)=>n+note.text.length,0)>96000)throw new Error('参考内容超过本次上限，请缩减知识点或参考笔记');
    return selected;
}
function fileName(point:PointRecord){const name=point.name.replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').replace(/[. ]+$/g,'').slice(0,60)||'知识点';return `${name}-${point.id}.md`;}
export const pointPath=(folder:string,point:PointRecord)=>`${safePath(folder)}/${fileName(point)}`;
export type ResolveNoteConflict=(path:string,before:string,after:string)=>Promise<boolean>;
export class KnowledgeNotes {
    constructor(public store:LoopStore,public folder:()=>string,private resolve:ResolveNoteConflict=async()=>false){}
    private body(point:PointRecord,task:AnalysisTask):string{
        const tasks=this.store.state.tasks.filter(t=>(t.id===task.id?t.pointIds:adoptedPointIds(t)).includes(point.id)&&(t.status==='completed'||t.id===task.id)&&!taskStale(this.store.repo,t)&&t.result);
        const sections=tasks.map(t=>{const value=t.result!.points.find(p=>p.existingId===point.id||hash(`${t.examId}\n${p.name}\n${p.meaning}`)===point.id.slice(3));return value?{task:t,value}:undefined;}).filter((v):v is NonNullable<typeof v>=>!!v);
        const latest=sections.at(-1)?.value??task.result!.points.find(p=>p.existingId===point.id)??task.result!.points[0]!;
        const stats=pointStatistics({repo:this.store.repo,state:{...this.store.state,tasks:this.store.state.tasks.map(t=>t.id===task.id?{...t,status:'completed' as const,
            savedPointIndices:[...new Set([...savedIndices(t),...t.result!.points.flatMap((p,i)=>p.existingId===point.id?[i]:[])])]}:t)}}).find(s=>s.point.id===point.id);
        return [
            '## 重点解释',latest.explanation,'## 需要重点掌握',latest.advice,
            '## 错题与错因依据',...sections.map(({task:t,value:p})=>`### ${t.input.submittedAt} · ${this.store.repo.exams.find(e=>e.id===t.examId)?.subjects.find(s=>s.id===t.subjectId)?.name??t.subjectId}\n- 题目：${t.questionId}\n- 答卷：[回看答卷](obsidian://examflow?attempt=${encodeURIComponent(t.attemptId)}&question=${encodeURIComponent(t.questionId)})\n- 题干：${t.input.question.stem}\n- 评分：${t.input.score.earnedPoints}/${t.input.score.points}${t.input.confirmed?'（已确认）':'（未确认，仅供建议）'}\n- 错因：${reasons[p.reason]}${p.uncertain?'（待验证）':''}\n- 作答依据：${p.evidence||'不足，待验证'}\n\n${p.advice}`),
            '## 掌握证据摘要',`截至 ${now()}；有效作答 ${stats?.outcomes.filter(o=>o.confirmed).length??0} 次。${stats?.mastered?'已达到掌握标准':'尚未达到掌握标准'}。实时状态以插件中根据有效答卷重算的结果为准。`
        ].join('\n\n');
    }
    async update(pointId:string,taskId:string){
        const point=this.store.state.points.find(p=>p.id===pointId),task=this.store.state.tasks.find(t=>t.id===taskId);
        if(!point||!task?.result||point.detached)throw new Error('知识点或分析结果不存在');
        if(!inside(point.path,this.folder()))throw new Error('知识点笔记已移出配置目录，请调整路径或恢复位置');
        const storage=this.store.repo.storage;
        const revision=this.store.state.revisions.find(r=>r.pointId===pointId&&r.taskId===taskId&&!r.undone);
        if(revision){
            const current=await storage.readText(point.path);
            if(current!==revision.after){if(current!==revision.before)throw new Error(`笔记有后续修改，未覆盖：${point.path}`);await storage.writeText(point.path,revision.after,current);}
            await this.store.mutate(s=>{s.points.find(p=>p.id===pointId)!.aiHash=hash(aiSection(revision.after)!.body);});return;
        }
        const current=await storage.readText(point.path);
        if(current===null&&point.aiHash)throw new Error(`知识点笔记已删除，请恢复或解除关联：${point.path}`);
        const section=current===null?null:aiSection(current),body=this.body(point,task);
        if(body.includes(AI_START)||body.includes(AI_END))throw new Error('分析内容包含保留标记');
        if(current!==null&&(!section||managedId(current)!==point.id))throw new Error('笔记标识或 AI 区域已更改，请核对后恢复');
        if(section&&point.aiHash!==hash(section.body)&&!await this.resolve(point.path,section.body,body))throw new Error('已保留人工修改，尚未更新该笔记');
        const block=`${AI_START}\n${body}\n${AI_END}`;
        const after=current===null?`---\ntags: [ExamFlow/知识点]\ncreated: ${now().slice(0,10)}\nstatus: 学习中\nexamflow_id: ${point.id}\nexamflow_exam: ${point.examId}\nexamflow_subjects: [${point.subjectIds.join(', ')}]\n---\n\n# ${point.name}\n\n${block}\n\n## 人工补充\n\n`:current.slice(0,section!.start)+block+current.slice(section!.end);
        const record={id:id('revision'),pointId,path:point.path,before:current,after,createdAt:now(),taskId};
        await this.store.mutate(s=>{s.revisions.push(record);});
        // Storage keeps the baseline from the read above; a later external edit is rejected.
        await storage.writeText(point.path,after,current);
        await this.store.mutate(s=>{s.points.find(p=>p.id===pointId)!.aiHash=hash(body);});
    }
    async undo(revisionId:string){
        const revision=this.store.state.revisions.find(r=>r.id===revisionId&&!r.undone);if(!revision)throw new Error('更新记录不存在或已撤销');
        const storage=this.store.repo.storage,current=await storage.readText(revision.path);
        if(current!==revision.after)throw new Error('笔记存在后续修改，不能直接撤销；请先核对差异');
        // Preserve the stable note and all user sections even when undoing its creation.
        const before=revision.before??revision.after.replace(`${AI_START}\n${aiSection(revision.after)!.body}\n${AI_END}`,`${AI_START}\n本次 AI 更新已撤销。\n${AI_END}`);
        await storage.writeText(revision.path,before,current);
        await this.store.mutate(s=>{s.revisions.find(r=>r.id===revisionId)!.undone=true;const point=s.points.find(p=>p.id===revision.pointId);if(point)point.aiHash=hash(aiSection(before)?.body??'');const task=s.tasks.find(t=>t.id===revision.taskId);if(task){task.savedPointIndices=savedIndices(task).filter(i=>task.result?.points[i]?.existingId!==revision.pointId);task.pointIds=task.pointIds.filter(id=>id!==revision.pointId);if(!task.savedPointIndices.length)task.status='undone';}});
    }
    async repair(pointId:string,action:'restore'|'detach'){
        const point=this.store.state.points.find(p=>p.id===pointId);if(!point)throw new Error('知识点不存在');
        if(action==='detach'){await this.store.mutate(s=>{s.points.find(p=>p.id===pointId)!.detached=true;});return;}
        const text=[...this.store.state.revisions].reverse().find(r=>r.pointId===pointId&&!r.undone)?.after;
        if(!text)throw new Error('没有可恢复的笔记版本');
        if(await this.store.repo.storage.readText(point.path)!==null)throw new Error('目标路径已存在，不覆盖；请先核对文件');
        if(!inside(point.path,this.folder()))throw new Error('恢复路径不在配置目录内');
        await this.store.repo.storage.writeText(point.path,text);
    }
    async migrate(folder:string){
        folder=safePath(folder);const storage=this.store.repo.storage;
        const moves:{point:PointRecord;target:string;text:string;copied:boolean}[]=[];
        for(const point of this.store.state.points.filter(p=>!p.detached)){
            const target=pointPath(folder,point);if(target===point.path)continue;
            const text=await storage.readText(point.path);if(text===null)throw new Error(`笔记缺失，先处理再迁移：${point.path}`);
            const existing=await storage.readText(target);if(existing!==null&&existing!==text)throw new Error(`目标已存在其他内容：${target}`);
            moves.push({point,target,text,copied:existing===text});
        }
        // Copy and register first; originals are retained if registration fails.
        for(const move of moves)if(!move.copied)await storage.writeText(move.target,move.text,null);
        await this.store.mutate(s=>{for(const move of moves){s.points.find(p=>p.id===move.point.id)!.path=move.target;for(const r of s.revisions.filter(r=>r.pointId===move.point.id))r.path=move.target;}});
        for(const move of moves){if(await storage.adapter.read(move.point.path)!==move.text)throw new Error('原笔记迁移期间被修改，已保留两份，请核对');await storage.adapter.remove(move.point.path);}
    }
}
