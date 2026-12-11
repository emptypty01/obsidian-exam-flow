import type {Adapter} from '../../src/data/storage';
export function memoryAdapter(): Adapter {
    const files = new Map<string,string>(),folders=new Set<string>(),mtimes=new Map<string,number>();
    let clock = 1;
    const touch = (p:string)=>{ mtimes.set(p, Date.now() + clock++); };
    return {exists:async p=>files.has(p)||folders.has(p),read:async p=>{if (!files.has(p)) throw new Error('not found'); return files.get(p)!;},write:async(p,v)=>{files.set(p,v);touch(p);const parts=p.split('/').slice(0,-1);for(let i=1;i<=parts.length;i++){const dir=parts.slice(0,i).join('/');if(!folders.has(dir)){folders.add(dir);touch(dir);}}},
        rename:async(a,b)=>{files.set(b,files.get(a)!); files.delete(a); touch(b);},remove:async p=>{files.delete(p); mtimes.delete(p);},
        rmdir:async(p,recursive)=>{if(recursive){for(const k of [...files.keys()])if(k.startsWith(p+'/'))files.delete(k);for(const d of [...folders])if(d===p||d.startsWith(p+'/'))folders.delete(d);}else folders.delete(p);},
        stat:async p=>files.has(p)?{size:files.get(p)!.length,mtime:mtimes.get(p)??0}:folders.has(p)?{size:0,mtime:mtimes.get(p)??0}:null,
        mkdir:async p=>{if(!folders.has(p)){folders.add(p);touch(p);}},list:async p=>({files:[...files.keys()].filter(k=>k.startsWith(p+'/')&&!k.slice(p.length+1).includes('/')),folders:[...folders].filter(k=>k.startsWith(p+'/')&&!k.slice(p.length+1).includes('/'))}),
        process:async(p,f)=>{const v=f(files.get(p)!); files.set(p,v); touch(p); return v;}};
}
