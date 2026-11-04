import {z} from 'zod';
import type {Attempt,Question,QuestionScore,UserAnswer,Paper,PaperConfig} from '../types/domain';
import {questionSchema} from '../domain/validation';
import {paperSchema,userAnswerSchema,questionScoreSchema} from '../data/schemas';

export const reasons={concept:'概念不清',omission:'知识遗漏',confusion:'概念混淆',misread:'审题失误',calculation:'推导或计算错误',expression:'表达不完整',unverified:'原因待验证'};
export const analysisSchema=z.object({summary:z.string().trim().min(1).max(8000),points:z.array(z.object({
    existingId:z.string().regex(/^kp_[\w-]+$/).optional(),name:z.string().trim().min(1).max(100),meaning:z.string().trim().min(1).max(1000),
    explanation:z.string().trim().min(1).max(16000),advice:z.string().trim().min(1).max(8000),
    reason:z.enum(['concept','omission','confusion','misread','calculation','expression','unverified']),
    evidence:z.string().max(4000),uncertain:z.boolean()
})).min(1).max(5)});
export type AnalysisResult=z.infer<typeof analysisSchema>;
export interface AnalysisInput {attemptId:string;question:Question;answer:UserAnswer|null;score:QuestionScore;confirmed:boolean;submittedAt:string}
export interface AnalysisTask {
    id:string;examId:string;subjectId:string;questionId:string;attemptId:string;inputHash:string;
    input:AnalysisInput;createdAt:string;status:'pending'|'generated'|'completed'|'failed'|'undone';
    result?:AnalysisResult;pointIds:string[];error?:string;
    history?:AnalysisInput[];historyHash?:string;savedPointIndices?:number[];
}
export interface PointRecord {id:string;name:string;meaning:string;examId:string;subjectIds:string[];path:string;aiHash?:string;detached?:boolean}
export interface NoteRevision {id:string;pointId:string;path:string;before:string|null;after:string;createdAt:string;taskId:string;undone?:boolean}
export interface PaperCommit {id:string;key:string;config:PaperConfig;questions:Question[];paper?:Paper;status:'generating'|'draft'|'saving'|'completed';createdAt:string;error?:string}
export interface LoopState {schemaVersion:1;points:PointRecord[];tasks:AnalysisTask[];revisions:NoteRevision[];commits:PaperCommit[]}
export const emptyLoop=():LoopState=>({schemaVersion:1,points:[],tasks:[],revisions:[],commits:[]});
const str=z.string(),point=z.object({id:str.regex(/^kp_[\w-]+$/),name:str,meaning:str,examId:str,subjectIds:z.array(str),path:str,aiHash:str.optional(),detached:z.boolean().optional()});
// Historical input is retained for auditing; each live input is built from validated repository entities.
export const loopSchema=z.object({schemaVersion:z.literal(1),points:z.array(point),tasks:z.array(z.object({id:str,examId:str,subjectId:str,questionId:str,attemptId:str,inputHash:str,
    input:z.object({attemptId:str,question:questionSchema,answer:userAnswerSchema.nullable(),score:questionScoreSchema,confirmed:z.boolean(),submittedAt:str}),
    createdAt:str,status:z.enum(['pending','generated','completed','failed','undone']),result:analysisSchema.optional(),pointIds:z.array(str),error:str.optional(),
    history:z.array(z.object({attemptId:str,question:questionSchema,answer:userAnswerSchema.nullable(),score:questionScoreSchema,confirmed:z.boolean(),submittedAt:str})).optional(),
    historyHash:str.optional(),savedPointIndices:z.array(z.number().int().nonnegative()).optional()})),
    revisions:z.array(z.object({id:str,pointId:str,path:str,before:str.nullable(),after:str,createdAt:str,taskId:str,undone:z.boolean().optional()})),
    commits:z.array(z.object({id:str,key:str,config:paperSchema.shape.config,questions:z.array(questionSchema),paper:paperSchema.optional(),status:z.enum(['generating','draft','saving','completed']),createdAt:str,error:str.optional()}))});
export function confirmedScore(attempt:Attempt,q:Question,score:QuestionScore){return q.answer.kind!=='subjective'||score.manualAdjusted===true;}
