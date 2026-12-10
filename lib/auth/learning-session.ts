import type { PgQuery } from "@worlds-hub/auth/postgres-links";
import { database } from "@/db/repository";
import { getAuth } from "./server";
import { createWorldsConfig, hasManagedSessionCookie } from "./worlds";
import {resolveProjectIdentity,requireProjectUser} from "./project-identity";
import {loadManagedOwner} from './managed-owner';
import type {AuthConfig} from '@worlds-hub/auth';
import {managedTransitionIdentity} from './managed-transition';

export const worldsQuery: PgQuery = async (text, values) => database().query(text, values);
export const worldsConfig = () => createWorldsConfig(process.env, worldsQuery);
export const projectManagedOwner=(request:Request,config:AuthConfig)=>loadManagedOwner(request,
 {origin:config.origin,issuer:process.env.NEON_AUTH_BASE_URL!,cookieSecret:process.env.NEON_AUTH_COOKIE_SECRET!},worldsQuery);

export async function projectLegacyProof(request:Request,config:AuthConfig){
  if(!hasManagedSessionCookie(request))return false;
  const {user,error}=await managedTransitionIdentity(request,{origin:config.origin,issuer:process.env.NEON_AUTH_BASE_URL!,cookieSecret:process.env.NEON_AUTH_COOKIE_SECRET!},worldsQuery,undefined,true);
  if(error)throw error;
  return !!user;
}

export async function projectIdentity(request:Request){
  return resolveProjectIdentity(request,worldsConfig(),worldsQuery,async()=>{
    const {data,error}=await getAuth().getSession();
    return {user:data?.user,error};
  });
}
// Existing learning callers use the same resolver as contributions and administration.
export const learningIdentity=projectIdentity;
export async function requireLearningUser(request:Request){return requireProjectUser(await projectIdentity(request));}
