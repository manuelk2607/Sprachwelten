import {SESSION_COOKIE,type AuthConfig} from '@worlds-hub/auth';
import type {PgQuery} from '@worlds-hub/auth/postgres-links';
import {worldsIdentity,type LearningUser} from './worlds';
import {GameError} from '../game';

export interface ProjectIdentity {
  user?:LearningUser|null;
  error:unknown;
  source:'legacy'|'worlds'|'anonymous';
  authenticated:boolean;
  csrf?:string;
}
export type ProjectStatus={user:LearningUser|null;source:ProjectIdentity['source'];csrf?:string};
// The browser receives the same selected identity as private server routes,
// without the provider's email, roles, session token or other directory fields.
export function projectStatus(identity:ProjectIdentity):ProjectStatus{
  if(identity.error)throw new GameError('Die Anmeldung konnte nicht geprüft werden. Bitte versuche es erneut.',503);
  return {user:identity.user?{id:identity.user.id,name:identity.user.name}:null,source:identity.source,
    ...(identity.source==='worlds'&&identity.csrf?{csrf:identity.csrf}:{})};
}
type LegacyIdentity=()=>Promise<{user?:LearningUser|null;error:unknown}>;
export async function resolveProjectIdentity(request:Request,config:AuthConfig|undefined,query:PgQuery,legacy:LegacyIdentity):Promise<ProjectIdentity>{
  if(!config){
    const local=await legacy();
    return {...local,source:local.error||local.user?'legacy':'anonymous',authenticated:!!local.user};
  }
  // Native sessions issued for ownership proof never authenticate app routes.
  const central=(request.headers.get('cookie')??'').split(';').some(value=>value.trim().startsWith(SESSION_COOKIE+'='));
  if(!central)return {error:null,source:'anonymous',authenticated:false};
  if(new URL(request.url).origin!==config.origin)throw new GameError('Diese Anfrage ist nicht erlaubt.',403);
  const identity=await worldsIdentity(request,config,query);
  return {...identity,error:null,source:'worlds'};
}
export function requireProjectUser(identity:ProjectIdentity){
  if(identity.error)throw new GameError('Die Anmeldung konnte nicht geprüft werden. Bitte versuche es erneut.',503);
  if(!identity.user)throw new GameError('Bitte melde dich an, um diese Funktion zu nutzen.',401);
  return identity.user;
}
