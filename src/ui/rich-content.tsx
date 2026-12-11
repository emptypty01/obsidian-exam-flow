import type {App} from 'obsidian';
import {useEffect,useMemo,useState} from 'preact/hooks';
import {contentParts,type ContentPart} from './image-content';

function ImageLightbox({src,alt,path,app,onClose}:{src:string;alt:string;path:string;app:App;onClose:()=>void}){
    const [zoom,setZoom]=useState(1);
    useEffect(()=>{
        const onKeyDown=(event:KeyboardEvent)=>{
            if(event.key==='Escape'){event.preventDefault();event.stopPropagation();onClose();}
            else if(event.key==='+'||event.key==='='){event.preventDefault();setZoom(z=>Math.min(4,Math.round((z+0.25)*100)/100));}
            else if(event.key==='-'){event.preventDefault();setZoom(z=>Math.max(0.5,Math.round((z-0.25)*100)/100));}
            else if(event.key==='0'){event.preventDefault();setZoom(1);}
        };
        window.addEventListener('keydown',onKeyDown,true);
        return()=>window.removeEventListener('keydown',onKeyDown,true);
    },[onClose]);

    return <div class="ef-lightbox-backdrop" role="dialog" aria-modal="true" aria-label={`图片预览：${alt}`} onClick={e=>{if(e.target===e.currentTarget)onClose();}}>
        <div class="ef-lightbox-toolbar">
            <span class="ef-lightbox-title">{alt}</span>
            <div class="ef-actions">
                <button type="button" onClick={()=>setZoom(z=>Math.max(0.5,Math.round((z-0.25)*100)/100))}>缩小</button>
                <button type="button" onClick={()=>setZoom(1)}>{Math.round(zoom*100)}%</button>
                <button type="button" onClick={()=>setZoom(z=>Math.min(4,Math.round((z+0.25)*100)/100))}>放大</button>
                <button type="button" onClick={()=>{onClose();void app.workspace.openLinkText(path,'',false);}}>新标签打开</button>
                <button type="button" onClick={onClose}>关闭</button>
            </div>
        </div>
        <div class="ef-lightbox-stage" onClick={e=>{if(e.target===e.currentTarget)onClose();}} onWheel={e=>{if(!e.ctrlKey&&!e.metaKey)return;e.preventDefault();setZoom(z=>Math.min(4,Math.max(0.5,Math.round((z+(e.deltaY<0?0.2:-0.2))*100)/100)));}}>
            <img src={src} alt={alt} style={{transform:`scale(${zoom})`}}/>
        </div>
    </div>;
}

function LocalImage({app,part}:{app:App;part:Extract<ContentPart,{kind:'image'}>}){
    const [failed,setFailed]=useState(false);
    const [lightboxOpen,setLightboxOpen]=useState(false);
    const file=app.vault.getAbstractFileByPath(part.path);
    const src=file&&'extension' in file?app.vault.getResourcePath(file as import('obsidian').TFile):undefined;
    useEffect(()=>setFailed(false),[src]);
    if(!src||failed)return <span class="ef-image-missing" role="status">图片无法显示：{part.path}</span>;
    return <span class="ef-image"><a href={src} aria-label={`预览原图：${part.alt}`} onClick={e=>{e.preventDefault();if(e.ctrlKey||e.metaKey){void app.workspace.openLinkText(part.path,'',false);return;}setLightboxOpen(true);}}>
        <img src={src} alt={part.alt} width={part.width} loading="lazy" decoding="async" onError={()=>setFailed(true)}/>
    </a>{lightboxOpen&&<ImageLightbox src={src} alt={part.alt} path={part.path} app={app} onClose={()=>setLightboxOpen(false)}/>}</span>;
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
