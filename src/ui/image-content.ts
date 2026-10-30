export type ContentPart = {kind:'text';text:string}|{kind:'image';path:string;alt:string;width?:number};
/** 只接受知识库根相对的本地位图，不解析任意HTML或远程资源。 */
export function imagePath(raw:string):string|null {
    let path:string;try{path=decodeURIComponent(raw.trim());}catch{return null;}
    if(!path||/[\\:#?\x00-\x1f]/.test(path)||path.startsWith('/')||path.split('/').some(p=>!p||p==='.'||p==='..'))return null;
    return /\.(?:png|jpe?g|gif|webp|bmp|avif)$/i.test(path)?path:null;
}
export function contentParts(text:string):ContentPart[] {
    const pattern=/!\[\[([^\]\r\n]+)\]\]|!\[([^\]\r\n]*)\]\((?:<([^>\r\n]+)>|([^()\r\n]+))\)/g;
    const parts:ContentPart[]=[];let at=0;
    for(const match of text.matchAll(pattern)){
        if(match.index!>at)parts.push({kind:'text',text:text.slice(at,match.index)});
        const wiki=match[1]?.split('|'),raw=wiki?.[0]??match[3]??match[4]??'',path=imagePath(raw);
        if(path){const size=wiki?.[1],width=size&&/^\d+$/.test(size)?Math.min(2400,Math.max(1,Number(size))):undefined;
            parts.push({kind:'image',path,alt:match[2]||(!width&&size)||path.split('/').at(-1)!,width});
        }else parts.push({kind:'text',text:match[0]});
        at=match.index!+match[0].length;
    }
    if(at<text.length)parts.push({kind:'text',text:text.slice(at)});
    return parts;
}
