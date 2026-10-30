import type {Repository} from '../data/repository';
import {clone} from '../core';
import {safePath} from '../data/storage';
import {emptyLoop,loopSchema,type LoopState} from './model';

export class LoopStore {
    state:LoopState=emptyLoop();
    private queue:Promise<void>=Promise.resolve();
    constructor(public repo:Repository){}
    get path(){return this.repo.path('state/learning-loop.json');}
    async load(){
        const raw=await this.repo.storage.readJson<unknown>(this.path);
        this.state=raw?loopSchema.parse(raw) as unknown as LoopState:emptyLoop();
        for(const p of this.state.points)safePath(p.path);
        for(const r of this.state.revisions)safePath(r.path);
        for(const list of [this.state.points,this.state.tasks,this.state.revisions,this.state.commits])if(new Set(list.map(v=>v.id)).size!==list.length)throw new Error('学习闭环状态 ID 重复');
        this.repo.loopData=this.state;
    }
    mutate(update:(state:LoopState)=>void):Promise<void>{
        const next=this.queue.catch(()=>{}).then(async()=>{const state=clone(this.state);update(state);loopSchema.parse(state);await this.repo.storage.writeJson(this.path,state);this.state=state;this.repo.loopData=state;});
        this.queue=next;return next;
    }
}
