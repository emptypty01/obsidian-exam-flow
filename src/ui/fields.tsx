import {useId} from 'preact/hooks';
import {cloneElement,isValidElement,type ComponentChildren,type VNode} from 'preact';
import type {QuestionType} from '../types/domain';

export const typeNames:Record<QuestionType,string>={single_choice:'单选',multiple_choice:'多选',true_false:'判断',fill_blank:'填空',short_answer:'简答',case_analysis:'案例',essay:'论文'};
export function Field({label,children}:{label:string;children:ComponentChildren}){
    const id=useId();
    return <label class="ef-field"><span id={id}>{label}</span>{isValidElement(children)?cloneElement(children as VNode<{'aria-labelledby'?:string}>,{'aria-labelledby':id}):children}</label>;
}
export function Empty({children}:{children:ComponentChildren}){return <p class="ef-empty">{children}</p>;}
