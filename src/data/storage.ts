import {FlowError,hash,id} from '../core';

export interface Adapter {
    exists(path:string):Promise<boolean>;
    read(path:string):Promise<string>;
    readBinary?(path:string):Promise<ArrayBuffer>;
    write(path:string,data:string):Promise<void>;
    process?(path:string,fn:(data:string)=>string):Promise<string>;
    rename(from:string,to:string):Promise<void>;
    remove(path:string):Promise<void>;
    rmdir?(path:string,recursive:boolean):Promise<void>;
    stat?(path:string):Promise<{size:number;mtime:number}|null>;
    mkdir(path:string):Promise<void>;
    list(path:string):Promise<{files:string[];folders:string[]}>;
}
export function safePath(path:string):string {
    const p=path.replace(/\\/g,'/').replace(/\/+$/,'');
    if (!p || p.startsWith('/') || p.includes(':') || p.split('/').some(s=>s==='..'||s==='.'||!s) || p.startsWith('.obsidian')) throw new FlowError('invalid_path','数据路径必须是 vault 内的普通相对路径');
    return p;
}
export class Storage {
    conflictRegistry?:string;
    recoverJson?:(path:string)=>Promise<unknown|null>;
    recovered?:(path:string)=>void;
    private baseline=new Map<string,string|null>();
    private queues=new Map<string,Promise<unknown>>();
    constructor(public adapter:Adapter,public deviceId:string) {}
    async mkdir(path:string):Promise<void> {
        const parts=safePath(path).split('/');
        for(let i=1;i<=parts.length;i++) {const p=parts.slice(0,i).join('/'); if(!await this.adapter.exists(p)) {try{await this.adapter.mkdir(p);}catch(e){if(!await this.adapter.exists(p)) throw e;}}}
    }
    async readText(path:string):Promise<string|null> {
        safePath(path); const value=await this.adapter.exists(path)?await this.adapter.read(path):null;
        this.baseline.set(path,value===null?null:hash(value)); return value;
    }
    async readJson<T>(path:string):Promise<T|null> {
        const raw=await this.readText(path); if(raw===null)return null;
        try{return JSON.parse(raw) as T;}catch{
            await this.adapter.write(`${path}.corrupt-${Date.now()}`,raw);
            const restored=await this.recoverJson?.(path);if(restored!==undefined&&restored!==null){this.recovered?.(path);return restored as T;}
            throw new FlowError('invalid_data','JSON 已损坏，已保留损坏副本；请从备份恢复');
        }
    }
    writeJson(path:string,value:unknown):Promise<void> {return this.writeText(path,JSON.stringify(value,null,2));}
    writeText(path:string,content:string,expected?:string|null):Promise<void> {
        safePath(path);
        const previous=this.queues.get(path)??Promise.resolve();
        const next=previous.catch(()=>{}).then(()=>this.write(path,content,expected)); this.queues.set(path,next);
        return next;
    }
    private async write(path:string,content:string,expected?:string|null):Promise<void> {
        await this.mkdir(path.split('/').slice(0,-1).join('/'));
        const current=await this.adapter.exists(path)?await this.adapter.read(path):null;
        // Unread existing files must be loaded explicitly before overwriting.
        const base=expected!==undefined?(expected===null?null:hash(expected)):this.baseline.has(path)?this.baseline.get(path):null;
        const currentHash=current===null?null:hash(current);
        const conflict=async()=>{
            const suffix=path.lastIndexOf('.'), copy=suffix>=0?`${path.slice(0,suffix)}.conflict-${this.deviceId}-${Date.now()}${path.slice(suffix)}`:`${path}.conflict-${this.deviceId}-${Date.now()}`;
            await this.adapter.write(copy,content);
            if(this.conflictRegistry){
                const registry=this.conflictRegistry;await this.mkdir(registry.split('/').slice(0,-1).join('/'));
                const entry={file:path,copy,deviceId:this.deviceId,createdAt:new Date().toISOString(),localSize:content.length,remoteSize:current?.length??0};
                if(await this.adapter.exists(registry)&&this.adapter.process)await this.adapter.process(registry,raw=>{const data=JSON.parse(raw) as {schemaVersion:number;entries:unknown[]};data.entries.push(entry);return JSON.stringify(data,null,2);});
                else if(!await this.adapter.exists(registry))await this.adapter.write(registry,JSON.stringify({schemaVersion:1,entries:[entry]},null,2));
            }
            throw new FlowError('conflict',`检测到外部修改，已保留冲突副本：${copy}`);
        };
        if(base!==currentHash) return conflict();
        const temp=`${path}.tmp-${id('write')}`;
        await this.adapter.write(temp,content);
        for(let attempt=0;attempt<2;attempt++) {
            try{
                if(current!==null && this.adapter.process) {
                    let changed=false;
                    await this.adapter.process(path,raw=>{if(hash(raw)!==base){changed=true;return raw;} return content;});
                    if(changed)return conflict();
                } else {
                    const latest=await this.adapter.exists(path)?await this.adapter.read(path):null;
                    if((latest===null?null:hash(latest))!==base)return conflict();
                    if(current===null)await this.adapter.rename(temp,path);
                    else throw new FlowError('write_failed',`当前适配器不支持原子更新；原文件未修改，内容保留于 ${temp}，请升级 Obsidian`);
                }
                this.baseline.set(path,hash(content));
                try{if(await this.adapter.exists(temp))await this.adapter.remove(temp);}catch{/* The target is committed; failed temporary cleanup must not repeat the mutation. */}
                return;
            }catch(error){if(error instanceof FlowError)throw error; if(attempt===1)throw new FlowError('write_failed',`保存失败，临时文件已保留：${temp}；请重试或导出备份`);}
        }
    }
    async list(path:string):Promise<string[]> {
        if(!await this.adapter.exists(path)) return [];
        return (await this.adapter.list(path)).files;
    }
    async listFolders(path:string):Promise<string[]> {
        if(!await this.adapter.exists(path)) return [];
        return (await this.adapter.list(path)).folders;
    }
    /** 递归删除目录树，兼容未提供 rmdir 的内存适配器。 */
    async removeTree(path:string):Promise<void> {
        safePath(path);
        if(!await this.adapter.exists(path)) return;
        const listed = await this.adapter.list(path);
        for (const subFolder of listed.folders) await this.removeTree(subFolder);
        for (const file of listed.files) {
            if (await this.adapter.exists(file)) await this.adapter.remove(file);
        }
        if (this.adapter.rmdir) {
            try { await this.adapter.rmdir(path, true); } catch { /* 目录已由并发操作移除时忽略 */ }
        }
    }
    /** 按时间/名称保留最新 maxKeep 个子目录，清理其余过期备份目录。 */
    async pruneFolders(parentPath:string, maxKeep:number, predicate?:(folderPath:string)=>boolean):Promise<string[]> {
        if (maxKeep <= 0) return [];
        const folders = (await this.listFolders(parentPath)).filter(folder => !predicate || predicate(folder));
        if (folders.length <= maxKeep) return [];

        // 优先使用适配器 stat.mtime，缺失时回退按目录名倒序（含 ISO 时间戳前缀天然有序）。
        const ranked = await Promise.all(folders.map(async folder => {
            let mtime = 0;
            if (this.adapter.stat) {
                try { mtime = (await this.adapter.stat(folder))?.mtime ?? 0; } catch { mtime = 0; }
            }
            return { folder, mtime };
        }));
        ranked.sort((a, b) => (b.mtime !== a.mtime ? b.mtime - a.mtime : b.folder.localeCompare(a.folder)));

        const removed: string[] = [];
        for (const item of ranked.slice(maxKeep)) {
            await this.removeTree(item.folder);
            removed.push(item.folder);
        }
        return removed;
    }
}
