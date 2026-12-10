import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import ts from 'typescript';
import { PGlite } from '@electric-sql/pglite';
const require=createRequire(import.meta.url), loaded={};
function module(name) {
 if(loaded[name]) return loaded[name];
 const js=ts.transpileModule(readFileSync(new URL(`../src/lib/consortium-proposals/${name}.ts`,import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const out={};new Function('require','exports',js)(id=>id.startsWith('./')?module(id.slice(2)):require(id),out);return loaded[name]=out;
}
const rules=module('proposal'), lance=module('lanceProprio');
const offer={id:'1',grupo:'1564',categ:'A1',segmento:'IMOVEIS',vlr_bem:1067023,pct_adm:19.92,prz_vda:224,pct_flex_red:50,vlr_parcela:2867.09,vlr_seguro:513.96,vlr_parc_seg:3381.05,qt_vagas:1017,qt_consorc:3120,seguro:'SEGURO NA CONTEMPLACAO'};
test('preserves official installments and the original post-contemplation formula',()=>{
 assert.equal(rules.monthlyPayment(offer,false),2867.09);assert.equal(rules.monthlyPayment(offer,true),3381.05);
 const ref=lance.valorReferenciaLance(1067023,19.92).referencia;
 assert.equal(Number(lance.calcParcelaPosContemplacao({referencia:ref,parcela_atual:2867.09,lance_total:0,prazo_total:224}).valor.toFixed(2)),5725.14);
 assert.equal(rules.proposalDetails([offer],rules.initialFilters)[0].after,null);
});
test('required insurance cannot emit the uninsured price and zero vacancies block issuance',()=>{
 const low={...offer,qt_vagas:10};assert.equal(rules.monthlyPayment(low,false),3381.05);
 assert.match(rules.issuanceError([{...offer,qt_vagas:0}],rules.initialFilters),/sem vagas/);
 assert.match(rules.issuanceError([offer,{...offer,id:'2'}],{...rules.initialFilters,lanceFipe:10000}),/individual/);
 assert.deepEqual(rules.distribuirLance(100,[1,1,1]),[33.33,33.33,33.34]);
});
test('database source, permissions, immutable versions and idempotency',async()=>{
 const db=await PGlite.create();
 const user='10000000-0000-4000-8000-000000000001',op='20000000-0000-4000-8000-000000000001',prod='30000000-0000-4000-8000-000000000001',company='40000000-0000-4000-8000-000000000001',request='50000000-0000-4000-8000-000000000001';
 try {
 await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE SCHEMA auth; CREATE SCHEMA crm; CREATE SCHEMA comercial_360; CREATE SCHEMA crm_scope_private; CREATE SCHEMA api_comercial;
 CREATE TABLE auth.users(id uuid primary key); INSERT INTO auth.users VALUES('${user}');
 CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
 CREATE TABLE comercial_360.produtos(produto_id uuid primary key,nome text,empresa_id uuid); INSERT INTO comercial_360.produtos VALUES('${prod}','Consórcio','${company}');
 CREATE TABLE crm_scope_private.company_map(slug text,empresa_id uuid); INSERT INTO crm_scope_private.company_map VALUES('cred','${company}');
 CREATE TABLE crm.oportunidades(oportunidade_id uuid primary key,produto_id uuid,nome_prospect text,titulo text,criado_em timestamptz DEFAULT now(),fechada_em timestamptz); INSERT INTO crm.oportunidades(oportunidade_id,produto_id,nome_prospect,titulo) VALUES('${op}','${prod}','Cliente sintético','Consórcio');
 CREATE FUNCTION crm_scope_private.context(text) RETURNS jsonb LANGUAGE plpgsql AS $$ BEGIN IF auth.uid() IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501'; END IF; RETURN '{}'; END $$;
 CREATE FUNCTION crm_scope_private.product_access(uuid,text,boolean) RETURNS boolean LANGUAGE sql AS $$ SELECT auth.uid() IS NOT NULL AND $2='cred' AND coalesce(current_setting('test.deny',true),'')<>'yes' $$;
 CREATE FUNCTION crm_scope_private.opportunity_access(uuid,text,boolean) RETURNS boolean LANGUAGE sql AS $$ SELECT $1='${op}'::uuid AND crm_scope_private.product_access('${prod}',$2,$3) $$;
 CREATE TABLE public.disponivel_para_vender(id bigint,grupo integer,categ text,segmento text,prz_grp integer,ass integer,prz_vda integer,prox_ass date,venc integer,pct_adm numeric,pctfun_res numeric,flex text,vlr_bem numeric,pct_mensal numeric,vlr_parcela numeric,vlr_seguro numeric,vlr_parc_seg numeric,seguro text,qt_consorc integer,qt_vagas integer,pct_flexred numeric,pct_sld_flex numeric,pct_lance_emb numeric,permite_furo text,indice_correcao text,periodo_correcao text,dt_ult_reaj date,dt_snapshot date,dt_geracao date);
 INSERT INTO public.disponivel_para_vender(id,grupo,categ,segmento,prz_vda,pct_adm,vlr_bem,vlr_parcela,vlr_parc_seg,qt_consorc,qt_vagas,dt_snapshot) VALUES(1,1564,'A1','IMOVEIS',224,19.92,1067023,2867.09,3381.05,3120,1017,'2026-12-10'),(2,1564,'A1','IMOVEIS',225,20,1067023,2800,3300,3120,1100,'2026-12-09');
 GRANT USAGE ON SCHEMA auth,crm_scope_private,api_comercial TO authenticated,anon;`);
 await db.exec(readFileSync(new URL('../supabase/migrations/20261210143006_crm_consorcio_proposals.sql',import.meta.url),'utf8'));
 await db.exec(readFileSync(new URL('../supabase/migrations/20261210144159_crm_consorcio_proposal_guards.sql',import.meta.url),'utf8'));
 await db.exec('SET ROLE authenticated');
 await assert.rejects(()=>db.query("SELECT api_comercial.consorcio_contexto('cred')"),e=>e.code==='42501');
 await db.query("SELECT set_config('request.jwt.claim.sub',$1,false)",[user]);
 const f={...rules.initialFilters,credito:1067023};
 const availability=(await db.query("SELECT api_comercial.consorcio_ofertas('cred',$1) x",[f])).rows[0].x;
 assert.equal(availability.rows.length,1);assert.equal(availability.rows[0].vlr_parcela,2867.09);assert.equal(availability.rows[0].id,'1');
 await assert.rejects(()=>db.query("SELECT api_comercial.consorcio_ofertas('ethernexus',$1)",[f]),e=>e.code==='42501');
 await assert.rejects(()=>db.query('SELECT * FROM crm.consorcio_propostas'),e=>e.code==='42501');
 const save=async(req=request,filters=f)=>(await db.query("SELECT api_comercial.consorcio_salvar('cred',$1,$2,$3,$4) x",[op,req,['1'],filters])).rows[0].x;
 const a=await save(),b=await save();assert.equal(a.id,b.id);assert.equal(a.versao,1);assert.equal(a.cartas[0].vlr_parcela,2867.09);
 await assert.rejects(()=>save(request,{...f,credito:123}),/idempotency_conflict/);
 const c=await save('50000000-0000-4000-8000-000000000002');assert.equal(c.versao,2);
 await assert.rejects(()=>save('50000000-0000-4000-8000-000000000003',{...f,vlr_parcela:1}),/invalid_filters/);
 await assert.rejects(()=>save('50000000-0000-4000-8000-000000000004',{...f,lanceProprio:1200000,embutido:30}),/invalid_bid/);
 await db.exec('RESET ROLE');await db.exec('UPDATE public.disponivel_para_vender SET qt_vagas=10 WHERE id=1');await db.exec('SET ROLE authenticated');
 const requiredFiltered=(await db.query("SELECT api_comercial.consorcio_ofertas('cred',$1) x",[{...f,parcelaMax:3000}])).rows[0].x;
 assert.equal(requiredFiltered.rows.length,0,'compulsory insurance is considered by maximum installment');
 await db.query("SELECT set_config('test.deny','yes',false)");await assert.rejects(()=>save(),e=>e.code==='42501');
 } finally {await db.close();}
});
