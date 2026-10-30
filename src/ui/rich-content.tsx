import type {App} from 'obsidian';
import {useEffect,useMemo,useState} from 'preact/hooks';
import {contentParts,type ContentPart} from './image-content';
function LocalImage({app,part}:{app:App;part:Extract<ContentPart,{kind:'image'}>}){
    const [failed,setFailed]=useState(false);
    const file=app.vault.getAbstractFileByPath(part.path);
    const src=file&&'extension' in file?app.vault.getResourcePath(file as import('obsidian').TFile):undefined;
    useEffect(()=>setFailed(false),[src]);
    if(!src||failed)return <span class="ef-image-missing" role="status">图片无法显示：{part.path}</span>;
    return <span class="ef-image"><a href={src} aria-label={`打开原图：${part.alt}`} onClick={e=>{e.preventDefault();void app.workspace.openLinkText(part.path,'',false);}}>
        <img src={src} alt={part.alt} width={part.width} loading="lazy" decoding="async" onError={()=>setFailed(true)}/>
    </a></span>;
}
export function RichContent({app,text}:{app:App;text:string}){
    const parts=useMemo(()=>contentParts(text),[text]);const [revision,refresh]=useState(0);
    useEffect(()=>{
        if(!parts.some(p=>p.kind==='image'))return;
        const changed=(file:{path:string},oldPath?:string)=>{if(parts.some(p=>p.kind==='image'&&[file.path,oldPath].some(path=>path&&(p.path===path||p.path.startsWith(path+'/')))))refresh(n=>n+1);};
        const events=[app.vault.on('create',changed),app.vault.on('delete',changed),app.vault.on('rename',changed),app.vault.on('modify',changed)];
        return()=>events.forEach(ref=>app.vault.offref(ref));
    },[app,parts]);
    return <span class="ef-rich-content">{parts.map((p,i)=>p.kind==='text'?p.text:<LocalImage key={`${i}:${p.path}:${revision}`} app={app} part={p}/>)}</span>;
}
