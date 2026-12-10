BEGIN;
-- Keep original immutable migration; validate all monetary composition on the DB boundary.
CREATE OR REPLACE FUNCTION crm_scope_private.consorcio_ofertas(p_escopo text,p_filtros jsonb,p_ids text[] DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=''
AS $$
DECLARE latest date; resultado jsonb; produto uuid;
BEGIN
 IF auth.uid() IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='session_required'; END IF;
 PERFORM crm_scope_private.context(p_escopo);
 SELECT p.produto_id INTO produto FROM comercial_360.produtos p JOIN crm_scope_private.company_map m ON m.empresa_id=p.empresa_id
 WHERE m.slug='cred' AND lower(p.nome)='consórcio' LIMIT 1;
 IF produto IS NULL OR NOT crm_scope_private.product_access(produto,p_escopo,false) THEN
  RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='consortium_forbidden';
 END IF;
 IF p_ids IS NOT NULL AND (cardinality(p_ids)<1 OR cardinality(p_ids)>5) THEN RAISE EXCEPTION 'invalid_cards'; END IF;
 SELECT max(coalesce(dt_snapshot,dt_geracao)) INTO latest FROM public.disponivel_para_vender;
 SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) INTO resultado FROM (
  SELECT d.id::text AS id,d.grupo::text AS grupo,d.categ,d.segmento,d.prz_grp,d.ass,d.prz_vda,d.prox_ass,d.venc,
   d.pct_adm,d.pctfun_res AS pct_fun_res,d.flex,d.vlr_bem,d.pct_mensal,d.vlr_parcela,d.vlr_seguro,d.vlr_parc_seg,d.seguro,
   d.qt_consorc,d.qt_vagas,d.pct_flexred AS pct_flex_red,d.pct_sld_flex,d.pct_lance_emb,d.permite_furo,
   d.indice_correcao,d.periodo_correcao,d.dt_ult_reaj,d.dt_snapshot,d.dt_geracao
  FROM public.disponivel_para_vender d
  WHERE coalesce(d.dt_snapshot,d.dt_geracao)=latest
   AND (p_ids IS NULL OR d.id::text=ANY(p_ids))
   AND (p_ids IS NOT NULL OR (
    d.segmento=p_filtros->>'segmento'
    AND (p_filtros->>'modo'<>'credito' OR d.vlr_bem BETWEEN (p_filtros->>'credito')::numeric*(1-(p_filtros->>'margem')::numeric/100) AND (p_filtros->>'credito')::numeric*(1+(p_filtros->>'margem')::numeric/100))
    AND (coalesce((p_filtros->>'parcelaMin')::numeric,0)=0 OR CASE WHEN (coalesce((p_filtros->>'seguro')::boolean,false) OR upper(d.seguro) IN ('SEGURO OBRIGATORIO','SEGURO OBRIGATÓRIO') OR (d.qt_consorc>0 AND d.qt_vagas::numeric/d.qt_consorc*100<10)) THEN d.vlr_parc_seg ELSE d.vlr_parcela END >=(p_filtros->>'parcelaMin')::numeric)
    AND (coalesce((p_filtros->>'parcelaMax')::numeric,0)=0 OR CASE WHEN (coalesce((p_filtros->>'seguro')::boolean,false) OR upper(d.seguro) IN ('SEGURO OBRIGATORIO','SEGURO OBRIGATÓRIO') OR (d.qt_consorc>0 AND d.qt_vagas::numeric/d.qt_consorc*100<10)) THEN d.vlr_parc_seg ELSE d.vlr_parcela END <=(p_filtros->>'parcelaMax')::numeric)
    AND (coalesce((p_filtros->>'prazoMin')::integer,0)=0 OR d.prz_vda>=(p_filtros->>'prazoMin')::integer)
    AND (coalesce((p_filtros->>'prazoMax')::integer,0)=0 OR d.prz_vda<=(p_filtros->>'prazoMax')::integer)
    AND (coalesce(p_filtros->>'flex','TODAS')='TODAS' OR coalesce(d.pct_flexred,0)=(p_filtros->>'flex')::numeric)
   ))
  ORDER BY abs(d.vlr_bem-coalesce((p_filtros->>'credito')::numeric,d.vlr_bem)),d.vlr_parcela,d.id LIMIT 300
 ) x;
 RETURN jsonb_build_object('rows',resultado,'snapshot',latest,'limit',300);
END $$;

CREATE OR REPLACE FUNCTION crm_scope_private.consorcio_salvar(p_escopo text,p_oportunidade uuid,p_requisicao uuid,p_ids text[],p_filtros jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE proposta crm.consorcio_propostas; op crm.oportunidades; cartas jsonb; proxima integer; k text; c jsonb; i integer:=0; total_ref numeric; ref_value numeric; credit numeric; bid_own numeric; bid_fipe numeric; bid_emb numeric; emb_pct numeric; cents_left numeric; cents_alloc numeric; total_cents numeric;
BEGIN
 IF jsonb_typeof(p_filtros) IS DISTINCT FROM 'object' OR p_requisicao IS NULL OR p_oportunidade IS NULL THEN RAISE EXCEPTION 'invalid_filters'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_object_keys(p_filtros)key WHERE key<>ALL(ARRAY['segmento','modo','credito','margem','parcelaMin','parcelaMax','prazoMin','prazoMax','flex','seguro','lanceProprio','lanceFipe','embutido'])) THEN RAISE EXCEPTION 'invalid_filters'; END IF;
 FOREACH k IN ARRAY ARRAY['credito','margem','parcelaMin','parcelaMax','prazoMin','prazoMax','lanceProprio','lanceFipe','embutido'] LOOP
  IF jsonb_typeof(p_filtros->k) IS DISTINCT FROM 'number' OR (p_filtros->>k)::numeric<0 OR (p_filtros->>k)::numeric>1000000000000 THEN RAISE EXCEPTION 'invalid_filters'; END IF;
 END LOOP;
 IF jsonb_typeof(p_filtros->'seguro') IS DISTINCT FROM 'boolean' OR (p_filtros->>'margem')::numeric>50 OR (p_filtros->>'embutido')::numeric>30 OR (p_filtros->>'prazoMin')::numeric<>trunc((p_filtros->>'prazoMin')::numeric) OR (p_filtros->>'prazoMax')::numeric<>trunc((p_filtros->>'prazoMax')::numeric) THEN RAISE EXCEPTION 'invalid_filters'; END IF;
 IF p_filtros->>'segmento' IS NULL OR p_filtros->>'segmento'<>ALL(ARRAY['IMOVEIS','AUTOMOVEIS','MOTOCICLETAS','CAMINHOES']) OR p_filtros->>'modo' IS NULL OR p_filtros->>'modo'<>ALL(ARRAY['credito','parcela']) OR p_filtros->>'flex' IS NULL OR p_filtros->>'flex'<>ALL(ARRAY['TODAS','0','10','20','30','40','50']) THEN RAISE EXCEPTION 'invalid_filters'; END IF;
 IF p_ids IS NULL OR cardinality(p_ids)<1 OR cardinality(p_ids)>5 OR (SELECT count(DISTINCT id) FROM unnest(p_ids)id)<>cardinality(p_ids) THEN RAISE EXCEPTION 'invalid_cards'; END IF;
 IF cardinality(p_ids)>1 AND (p_filtros->>'lanceFipe')::numeric>0 THEN RAISE EXCEPTION 'invalid_filters'; END IF;
 PERFORM crm_scope_private.context(p_escopo);
 IF auth.uid() IS NULL OR NOT crm_scope_private.opportunity_access(p_oportunidade,p_escopo,true) THEN
  RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='crm_write_forbidden';
 END IF;
 SELECT * INTO op FROM crm.oportunidades WHERE oportunidade_id=p_oportunidade FOR UPDATE;
 IF NOT EXISTS(SELECT 1 FROM comercial_360.produtos WHERE produto_id=op.produto_id AND lower(nome)='consórcio') THEN RAISE EXCEPTION 'invalid_product'; END IF;
 SELECT * INTO proposta FROM crm.consorcio_propostas WHERE vendedor_id=auth.uid() AND requisicao_id=p_requisicao;
 IF FOUND THEN
  IF proposta.oportunidade_id<>p_oportunidade OR proposta.filtros<>p_filtros OR (SELECT array_agg(e->>'id' ORDER BY e->>'id') FROM jsonb_array_elements(proposta.cartas)e) IS DISTINCT FROM (SELECT array_agg(v ORDER BY v) FROM unnest(p_ids)v) THEN RAISE EXCEPTION 'idempotency_conflict'; END IF;
  RETURN to_jsonb(proposta);
 END IF;
 cartas:=crm_scope_private.consorcio_ofertas(p_escopo,p_filtros,p_ids)->'rows';
 IF jsonb_array_length(cartas)<>cardinality(p_ids) THEN RAISE EXCEPTION 'availability_changed'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(cartas)e WHERE coalesce((e->>'qt_vagas')::integer,0)=0) THEN RAISE EXCEPTION 'no_vacancies'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(cartas)e WHERE coalesce((e->>'vlr_bem')::numeric,0)<=0 OR coalesce((e->>'prz_vda')::integer,0)<=0 OR e->>'pct_adm' IS NULL) THEN RAISE EXCEPTION 'invalid_offer'; END IF;
 IF (p_filtros->>'lanceFipe')::numeric>0 AND EXISTS(SELECT 1 FROM jsonb_array_elements(cartas)e WHERE left(e->>'grupo',1)<>'3' OR e->>'segmento'='IMOVEIS') THEN RAISE EXCEPTION 'ineligible_fipe'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(cartas)e GROUP BY e->>'grupo' HAVING count(*)>min((e->>'qt_vagas')::integer)) THEN RAISE EXCEPTION 'no_vacancies'; END IF;
 IF (p_filtros->>'lanceProprio')::numeric>(SELECT sum((e->>'vlr_bem')::numeric*(1+(e->>'pct_adm')::numeric/100)) FROM jsonb_array_elements(cartas)e) THEN RAISE EXCEPTION 'invalid_bid'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(cartas)e WHERE
   (coalesce((e->>'qt_vagas')::numeric/nullif((e->>'qt_consorc')::numeric,0)*100,0)<10 OR upper(e->>'seguro')='SEGURO OBRIGATORIO')
   AND coalesce((e->>'vlr_parc_seg')::numeric,0)<=0) THEN RAISE EXCEPTION 'insurance_unavailable'; END IF;

 IF (p_filtros->>'modo'='credito' AND (p_filtros->>'credito')::numeric<=0) OR (p_filtros->>'modo'='parcela' AND (p_filtros->>'parcelaMax')::numeric<=0) OR ((p_filtros->>'parcelaMax')::numeric>0 AND (p_filtros->>'parcelaMin')::numeric>(p_filtros->>'parcelaMax')::numeric) OR ((p_filtros->>'prazoMax')::numeric>0 AND (p_filtros->>'prazoMin')::numeric>(p_filtros->>'prazoMax')::numeric) THEN RAISE EXCEPTION 'invalid_filters'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(cartas)e WHERE e->>'segmento' IS DISTINCT FROM p_filtros->>'segmento') THEN RAISE EXCEPTION 'invalid_offer'; END IF;
 SELECT sum((e->>'vlr_bem')::numeric*(1+(e->>'pct_adm')::numeric/100)) INTO total_ref FROM jsonb_array_elements(cartas)e;
 total_cents:=round((p_filtros->>'lanceProprio')::numeric*100);
 cents_left:=total_cents;
 FOR c IN SELECT value FROM jsonb_array_elements(cartas) LOOP
  i:=i+1;
  credit:=(c->>'vlr_bem')::numeric;
  ref_value:=credit+credit*(c->>'pct_adm')::numeric/100;
  -- Exact approved distribuirLance: round cents, residual on final card.
  cents_alloc:=CASE WHEN i=jsonb_array_length(cartas) THEN cents_left ELSE least(cents_left,round(total_cents*ref_value/total_ref)) END;
  cents_left:=cents_left-cents_alloc;
  bid_own:=cents_alloc/100;
  -- Exact approved calcularLanceFipe / limitarEmbutido.
  bid_fipe:=least((p_filtros->>'lanceFipe')::numeric,credit*0.60);
  emb_pct:=CASE WHEN (p_filtros->>'embutido')::numeric<=0 THEN 0 WHEN coalesce((c->>'pct_lance_emb')::numeric,0)>0 THEN least((p_filtros->>'embutido')::numeric,(c->>'pct_lance_emb')::numeric) ELSE (p_filtros->>'embutido')::numeric END;
  bid_emb:=ref_value*emb_pct/100;
  IF bid_own>ref_value OR bid_own+bid_fipe+bid_emb>ref_value OR credit-bid_fipe-bid_emb<0 THEN RAISE EXCEPTION 'invalid_bid'; END IF;
  IF NOT (p_filtros->>'seguro')::boolean AND coalesce((c->>'qt_consorc')::numeric,0)<=0 AND upper(coalesce(c->>'seguro','')) NOT IN ('SEGURO OBRIGATORIO','SEGURO OBRIGATÓRIO') THEN RAISE EXCEPTION 'availability_unconfirmed'; END IF;
 END LOOP;
 SELECT coalesce(max(versao),0)+1 INTO proxima FROM crm.consorcio_propostas WHERE oportunidade_id=p_oportunidade;
 INSERT INTO crm.consorcio_propostas(oportunidade_id,vendedor_id,requisicao_id,versao,nome_cliente,cartas,filtros)
 VALUES(p_oportunidade,auth.uid(),p_requisicao,proxima,coalesce(nullif(op.nome_prospect,''),op.titulo),cartas,p_filtros) RETURNING * INTO proposta;
 RETURN to_jsonb(proposta);
END $$;

COMMIT;
