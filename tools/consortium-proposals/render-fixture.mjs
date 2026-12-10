import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import ts from 'typescript';
const require=createRequire(import.meta.url),loaded={};
function module(name){if(loaded[name])return loaded[name];const js=ts.transpileModule(readFileSync(new URL(`../../src/lib/consortium-proposals/${name}.ts`,import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;const out={};new Function('require','exports',js)(id=>id.startsWith('./')?module(id.slice(2)):require(id),out);return loaded[name]=out;}
const g={id:'1',grupo:'1564',categ:'A1',segmento:'IMOVEIS',vlr_bem:1067023,pct_adm:19.92,prz_vda:224,pct_flex_red:50,vlr_parcela:2867.09,vlr_seguro:513.96,vlr_parc_seg:3381.05,qt_vagas:1017,qt_consorc:3120,seguro:'SEGURO NA CONTEMPLACAO',indice_correcao:'INCC',periodo_correcao:'SEMESTRAL',prox_ass:'2026-12-16',dt_snapshot:'2026-12-10'};
const doc=await module('pdf').createProposalPdf({id:'00000000-0000-4000-8000-000000000001',versao:1,nome_cliente:'CLIENTE SINTÉTICO - TESTE DO GERADOR INTERNO',criado_em:'2026-12-10T15:00:00Z',cartas:[g,{...g,id:'2',grupo:'1576',categ:'H1'}],filtros:{...module('proposal').initialFilters,lanceProprio:100000,embutido:20}});
const dir=new URL('../../tmp/pdfs/',import.meta.url);mkdirSync(dir,{recursive:true});writeFileSync(new URL('consorcio-fixture.pdf',dir),Buffer.from(doc.output('arraybuffer')));console.log(`PDF synthetic: ${doc.getNumberOfPages()} pages`);
