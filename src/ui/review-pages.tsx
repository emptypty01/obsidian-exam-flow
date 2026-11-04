import {useEffect,useState} from 'preact/hooks';
import type {ComponentChildren} from 'preact';
import type {Question,UserAnswer,Paper,WrongQuestionEntry} from '../types/domain';
import type {AnalysisTask} from '../learning/model';
import {reasons} from '../learning/model';
import {analysisInput,pointStatistics,savedIndices,taskStale} from '../learning/evidence';
import {round} from '../core';
import {RichContent} from './rich-content';
import {confirm} from './dialogs';
import {Field,Empty,typeNames} from './fields';
import type {Props} from './app';

export function usePagination<T>(items:T[],filterKey:string){
    const [state,setState]=useState({key:filterKey,page:0,size:20});
    useEffect(()=>setState(previous=>({...previous,key:filterKey,page:0})),[filterKey]);
    const pages=Math.max(1,Math.ceil(items.length/state.size)),page=Math.min(state.key===filterKey?state.page:0,pages-1);
    const change=(next:number,size=state.size)=>setState({key:filterKey,page:Math.max(0,Math.min(next,Math.max(1,Math.ceil(items.length/size))-1)),size});
    return {items:items.slice(page*state.size,(page+1)*state.size),page,pages,size:state.size,total:items.length,change};
}
export function Pagination({pager}:{pager:ReturnType<typeof usePagination>}){
    return <div class="ef-pagination" aria-label="分页">
        <span role="status">共 {pager.total} 条 · 第 {pager.page+1} / {pager.pages} 页</span>
        <Field label="每页条数"><select value={pager.size} onChange={e=>pager.change(0,Number(e.currentTarget.value))}>{[10,20,50].map(n=><option value={n}>{n} 条</option>)}</select></Field>
        <button disabled={pager.page===0} onClick={()=>pager.change(pager.page-1)}>上一页</button>
        <Field label="页码"><input type="number" min="1" max={pager.pages} value={pager.page+1} onChange={e=>{const n=Number(e.currentTarget.value);pager.change(Number.isInteger(n)?n-1:pager.page);}}/></Field>
        <button disabled={pager.page===pager.pages-1} onClick={()=>pager.change(pager.page+1)}>下一页</button>
    </div>;
}
function Disclosure({label,children}:{label:string;children:ComponentChildren}){
    const [open,setOpen]=useState(false);
    return <details onToggle={e=>setOpen(e.currentTarget.open)}><summary>{label}</summary>{open&&children}</details>;
}
function answerText(answer:UserAnswer|null|undefined){
    if(!answer)return '未作答';
    if(answer.kind==='true_false')return answer.value===undefined?'未作答':answer.value?'正确':'错误';
    return answer.text??answer.optionKey??answer.optionKeys?.join('、')??answer.blanks?.map((s,i)=>`${i+1}. ${s}`).join('\n')
        ??(answer.subAnswers?Object.entries(answer.subAnswers).map(([k,v])=>`${k}. ${v}`).join('\n'):'未作答');
}
export function QuestionDetails({p,q,answer}:{p:Props['p'];q:Question;answer?:UserAnswer|null}){
    const standard=q.answer.kind==='single_choice'?q.answer.optionKey:q.answer.kind==='multiple_choice'?q.answer.optionKeys.join('、')
        :q.answer.kind==='true_false'?(q.answer.value?'正确':'错误'):q.answer.kind==='fill_blank'?q.answer.blanks.map((b,i)=>`${i+1}. ${b.accepted.join(' / ')}`).join('\n'):q.answer.referenceAnswer;
    return <div class="ef-question-detail"><span class="ef-meta">{typeNames[q.type]} · {q.scoringRule.points} 分</span>
        <RichContent app={p.app} text={q.stem}/>{q.options?.map(o=><div class="ef-answer-option" key={o.key}><b>{o.key}.</b><RichContent app={p.app} text={o.text}/></div>)}
        {answer!==undefined&&<><h4>我的作答</h4><RichContent app={p.app} text={answerText(answer)}/></>}
        <h4>标准答案</h4><RichContent app={p.app} text={standard}/>
        {q.answer.kind==='subjective'&&<Disclosure label="评分标准">{q.answer.rubric.map(r=><p key={r.id}>{r.description} · {r.points} 分</p>)}</Disclosure>}
        <h4>解析</h4><RichContent app={p.app} text={q.explanation||'暂无解析'}/>
    </div>;
}
function AnalysisResultView({p,run,go,task}:{task:AnalysisTask}&Props){
    const [selected,setSelected]=useState<number[]>([]),saved=savedIndices(task),stale=taskStale(p.repo,task);
    if(!task.result)return null;
    const pending=selected.filter(i=>!saved.includes(i));
    return <section class="ef-analysis-result" aria-label="AI 分析结果">
        {stale&&<p class="ef-error">依据已变更，请重新分析后保存。</p>}
        {task.error&&<p class="ef-error" role="alert">{task.error}</p>}
        <RichContent app={p.app} text={task.result.summary}/>
        {task.result.points.map((point,index)=><div class="ef-analysis-point" key={index}>
            <label class="ef-option"><input type="checkbox" checked={saved.includes(index)||selected.includes(index)} disabled={saved.includes(index)||stale} onChange={e=>setSelected(e.currentTarget.checked?[...selected,index]:selected.filter(i=>i!==index))}/><strong>{point.name}</strong><span class="ef-meta">{saved.includes(index)?'已保存':''}</span></label>
            <p>{point.meaning}</p><p class="ef-meta">{reasons[point.reason]}{point.uncertain?' · 待验证':''}</p>
            <RichContent app={p.app} text={point.explanation}/><h5>复习建议</h5><RichContent app={p.app} text={point.advice}/>
            {point.evidence&&<blockquote>{point.evidence}</blockquote>}
            {saved.includes(index)&&point.existingId&&<button onClick={()=>run(()=>p.openKnowledgeNote(point.existingId!))}>打开知识点笔记</button>}
        </div>)}
        <div class="ef-actions"><button disabled={!pending.length||stale} onClick={()=>run(()=>p.wrongAnalysis.save(task.id,pending))}>保存到易错知识点</button>
            <button onClick={()=>run(async()=>{const a=p.repo.attempts.find(a=>a.id===task.attemptId);if(!a)throw new Error('原答卷已删除');await p.service.resume(a);go('report');})}>查看原答卷</button>
        </div>
        {p.learning.state.revisions.filter(r=>r.taskId===task.id&&!r.undone).slice().reverse().map(r=><button key={r.id} onClick={()=>run(async()=>{if(await confirm(p.app,'撤销笔记更新',`核对后撤销 ${r.path} 的本次 AI 更新；有后续修改时停止。`))await p.knowledgeNotes.undo(r.id);})}>撤销 {p.learning.state.points.find(k=>k.id===r.pointId)?.name??r.pointId} 更新</button>)}
    </section>;
}
function QuestionAnalysis(props:Props&{questionId:string}){
    const {p,run,questionId}=props,tasks=p.learning?.state.tasks.filter(t=>t.examId===p.activeExam.id&&t.questionId===questionId).slice().reverse()??[];
    const result=tasks.find(t=>t.result&&t.status!=='failed')??tasks.find(t=>t.result),latest=tasks[0];
    return <section aria-label="错题 AI 分析"><div class="ef-row"><h4>AI 分析</h4><button onClick={()=>run(()=>p.analyzeWrong({examId:p.activeExam.id,questionId,force:!!result}))}>{result?'重新分析':'AI 分析'}</button></div>
        {latest?.error&&latest.id!==result?.id&&<p class="ef-error" role="alert">{latest.error}</p>}
        {result?<AnalysisResultView {...props} key={result.id} task={result}/>:<Empty>暂无分析结果。</Empty>}
    </section>;
}
function WrongRow(props:Props&{entry:WrongQuestionEntry}){
    const {p,run,entry:w}=props,[open,setOpen]=useState(false),q=w.question!;
    const errors=w.attemptIds.map(id=>({input:analysisInput(p.repo,id,w.questionId),attempt:p.repo.attempts.find(a=>a.id===id)})).filter(v=>v.input&&v.attempt).reverse();
    return <article class="ef-review-row ef-wrong-row">
        <div class="ef-list-heading"><div><p class="ef-list-title">{q.stem}</p><p class="ef-meta">{p.activeExam.subjects.find(s=>s.id===q.subjectId)?.name??q.subjectId} · 错误 {w.wrongCount} 次 · {w.mastered?'已掌握':'待攻克'} · {new Date(w.lastWrongAt).toLocaleString()}</p></div>
            <div class="ef-actions"><button aria-expanded={open} onClick={()=>setOpen(!open)}>{open?'收起详情':'查看详情'}</button><button onClick={()=>run(()=>p.service.markMastered(w.questionId,!w.mastered))}>{w.mastered?'重新攻克':'标记已掌握'}</button></div>
        </div>
        {open&&<div class="ef-expanded"><QuestionDetails p={p} q={q}/><h4>历次错误（{errors.length}）</h4>{errors.map(({input,attempt})=><Disclosure key={attempt!.id} label={`${attempt!.paperTitle} · ${new Date(input!.submittedAt).toLocaleString()} · ${input!.score.earnedPoints}/${input!.score.points} 分`}>
            <QuestionDetails p={p} q={input!.question} answer={input!.answer}/><p>{input!.score.detail}</p>
            <button onClick={()=>run(async()=>{await p.service.resume(attempt!);props.go('report');})}>查看答卷</button>
        </Disclosure>)}<QuestionAnalysis {...props} questionId={w.questionId}/></div>}
    </article>;
}
export function Wrong(props:Props){
    const {p,run}=props,[subject,setSubject]=useState(''),[paper,setPaper]=useState(''),[mastery,setMastery]=useState('pending');
    const papers=p.repo.papers.filter(paper=>paper.examId===p.activeExam.id&&(!subject||paper.subjectIds.includes(subject)));
    const entries=p.service.wrong.filter(w=>w.question?.examId===p.activeExam.id&&(!subject||w.question.subjectId===subject)
        &&(mastery==='all'||w.mastered===(mastery==='mastered'))&&(!paper||w.attemptIds.some(id=>p.repo.attempts.some(a=>a.id===id&&a.paperId===paper))));
    const pager=usePagination(entries,JSON.stringify([subject,paper,mastery]));
    const stats=p.learning?pointStatistics(p.learning).filter(s=>s.point.examId===p.activeExam.id&&(!subject||s.point.subjectIds.includes(subject))):[];
    const tasks=p.learning?.state.tasks.filter(t=>t.examId===p.activeExam.id&&(!subject||t.subjectId===subject)&&(!paper||p.repo.attempts.some(a=>a.id===t.attemptId&&a.paperId===paper))).slice().reverse()??[];
    return <><div class="ef-filters ef-review-filters"><Field label="科目"><select value={subject} onChange={e=>{setSubject(e.currentTarget.value);setPaper('');}}><option value="">全部科目</option>{p.activeExam.subjects.map(s=><option value={s.id}>{s.name}</option>)}</select></Field>
        <Field label="来源试卷"><select value={paper} onChange={e=>setPaper(e.currentTarget.value)}><option value="">全部试卷</option>{papers.map(paper=><option value={paper.id}>{paper.title}</option>)}</select></Field>
        <Field label="掌握状态"><select value={mastery} onChange={e=>setMastery(e.currentTarget.value)}><option value="pending">待攻克</option><option value="mastered">已掌握</option><option value="all">全部状态</option></select></Field></div>
        <div class="ef-actions ef-toolbar"><button onClick={()=>run(()=>p.analyzeWrong({examId:p.activeExam.id,subjectId:subject||undefined,paperId:paper||undefined}))}>AI 一键分析错题</button><button onClick={()=>run(()=>confirm(p.app,'最近发送内容',p.learningPayloadText()))}>查看发送内容</button></div>
        {!entries.length&&<Empty>没有匹配的错题。</Empty>}{pager.items.map(w=><WrongRow {...props} key={w.questionId} entry={w}/>)}<Pagination pager={pager}/>
        <Disclosure label={`知识点统计（${stats.length}）`}>{stats.map(s=><article key={s.point.id}><h4>{s.point.name}</h4><p class="ef-meta">错误 {s.wrongCount} 次 · 重复出错 {s.repeatedWrong} 次 · {s.mastered?'达到掌握标准':'需加强/证据不足'}</p>
            <div class="ef-actions"><button onClick={()=>run(()=>p.openKnowledgeNote(s.point.id))}>打开知识点笔记</button><button onClick={()=>run(()=>confirm(p.app,'掌握证据与近期变化',[s.point.name,...s.outcomes.slice().reverse().map(e=>`${new Date(e.at).toLocaleString()} · 得分 ${round(e.ratio*100)}% · ${e.confirmed?'已确认':'未确认'} · 题目 ${e.questionId}`)].join('\n\n')))}>查看作答证据</button>
                <button onClick={()=>run(async()=>{if(await confirm(p.app,'恢复缺失笔记',s.point.path))await p.knowledgeNotes.repair(s.point.id,'restore');})}>恢复缺失笔记</button><button onClick={()=>run(async()=>{if(await confirm(p.app,'解除知识点关联','保留笔记及历史记录，停止将此知识点纳入训练推荐。'))await p.knowledgeNotes.repair(s.point.id,'detach');})}>解除关联</button></div></article>)}</Disclosure>
        <Disclosure label={`分析记录（${tasks.length}）`}>{tasks.map(t=><Disclosure key={t.id} label={`${new Date(t.createdAt).toLocaleString()} · ${t.input.question.stem.slice(0,60)} · ${t.result?'已分析':'待处理'}${taskStale(p.repo,t)?' · 依据已变更':''}`}>
            {t.result?<AnalysisResultView {...props} task={t}/>:<><p class="ef-error">{t.error}</p><button disabled={taskStale(p.repo,t)} onClick={()=>run(()=>p.wrongAnalysis.retry(t.id,p.operationController?.signal))}>重试分析</button></>}
        </Disclosure>)}</Disclosure>
    </>;
}
function HistoryRow({paper,...props}:Props&{paper:Paper}){
    const {p,go,run}=props,attempts=p.repo.attempts.filter(a=>a.paperId===paper.id).slice().sort((a,b)=>(b.submittedAt??b.createdAt).localeCompare(a.submittedAt??a.createdAt)),latest=attempts.find(a=>a.score);
    return <article class="ef-review-row ef-history-row"><div class="ef-list-heading"><div><h3>{paper.title}</h3><p class="ef-meta">{new Date(paper.createdAt).toLocaleString()} · {paper.subjectIds.map(id=>p.activeExam.subjects.find(s=>s.id===id)?.name??id).join('、')} · {paper.items.length} 题 · {paper.totalPoints} 分</p>
        <p class="ef-meta">最近成绩 {latest?.score?`${latest.score.earnedPoints}/${latest.score.totalPoints}${latest.status==='submitted'?'（待确认）':''}`:'暂无'} · 作答 {attempts.length} 次</p></div>
        <div class="ef-actions"><button onClick={()=>run(async()=>{await p.service.begin(paper);go('exam');})}>开始作答</button><button onClick={()=>run(async()=>{if(await confirm(p.app,'删除试卷',`将删除此试卷及其 ${attempts.length} 份答卷。删除前保留备份；进行中的答卷需先完成或放弃。`))await p.service.deletePaper(paper.id);})}>删除</button></div></div>
        <Disclosure label="查看试卷">{paper.items.map((item,i)=><Disclosure key={item.questionId} label={`第 ${i+1} 题 · ${item.snapshot.stem.slice(0,65)}`}><QuestionDetails p={p} q={item.snapshot}/></Disclosure>)}</Disclosure>
        <Disclosure label={`作答记录（${attempts.length}）`}>{!attempts.length&&<Empty>暂无作答记录。</Empty>}{attempts.map(a=><div class="ef-attempt-row" key={a.id}><span>{new Date(a.submittedAt??a.createdAt).toLocaleString()} · {a.status==='in_progress'?'进行中':a.status==='graded'?'已评分':a.status==='submitted'?'待评分':'已放弃'}{a.score?` · ${a.score.earnedPoints}/${a.score.totalPoints} 分`:''}</span>
            <button onClick={()=>run(async()=>{await p.service.resume(a);go(p.service.current?.status==='in_progress'?'exam':'report');})}>{a.status==='in_progress'?'继续作答':'查看答卷'}</button></div>)}</Disclosure>
    </article>;
}
export function History(props:Props){
    const {p,run}=props,[subject,setSubject]=useState(''),[text,setText]=useState('');
    const papers=p.repo.papers.filter(paper=>paper.examId===p.activeExam.id&&(!subject||paper.subjectIds.includes(subject))&&paper.title.toLowerCase().includes(text.trim().toLowerCase())).slice().sort((a,b)=>b.createdAt.localeCompare(a.createdAt)||b.id.localeCompare(a.id));
    const pager=usePagination(papers,JSON.stringify([subject,text]));
    return <><div class="ef-filters ef-review-filters"><Field label="科目"><select value={subject} onChange={e=>setSubject(e.currentTarget.value)}><option value="">全部科目</option>{p.activeExam.subjects.map(s=><option value={s.id}>{s.name}</option>)}</select></Field>
        <Field label="试卷名称"><input type="search" placeholder="搜索试卷" value={text} onInput={e=>setText(e.currentTarget.value)}/></Field></div>
        {p.learning?.state.commits.filter(c=>c.status!=='completed'&&c.config.examId===p.activeExam.id&&(!subject||c.config.subjectIds.includes(subject))).map(c=><div class="ef-recovery" key={c.id}><h3>{c.status==='generating'?'出题待继续':c.status==='draft'?'待采用的 AI 题':'保存待恢复'}</h3><p>{c.questions.length} 道 AI 题</p>{c.error&&<p class="ef-error">{c.error}</p>}<button onClick={()=>run(async()=>{if(c.status==='generating')await p.generateExamPaper(c.config);else await p.adoptGeneratedPaper(c.id);})}>{c.status==='generating'?'继续生成':c.status==='draft'?'预览并采用':'恢复保存'}</button></div>)}
        {!papers.length&&<Empty>{subject||text?'没有匹配的试卷。':'还没有生成试卷。'}</Empty>}{pager.items.map(paper=><HistoryRow {...props} key={paper.id} paper={paper}/>)}<Pagination pager={pager}/>
    </>;
}
