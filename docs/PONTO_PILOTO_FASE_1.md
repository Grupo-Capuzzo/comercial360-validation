# Ponto piloto — Fase 1: fundação segura

Status: **schema aplicado no `servopa-integrations` em 16/12/2026; integração visual/dados ainda pendente de validação.**

## Escopo entregue nesta fase

- schema isolado `ponto` aplicado pelas migrations de revisão `0001_ponto_piloto.review.sql` e `0002_ponto_rls_initplan.review.sql`;
- vínculo ativo por login e empresa, com papéis `colaborador`, `gestor_ponto` e `rh_ponto`;
- marcação imutável, evidência separada, ocorrência e auditoria;
- função única de gravação com horário do banco e idempotência por `command_id`; o payload normalizado é calculado no banco, não aceito como fingerprint do navegador;
- RLS de leitura com os respectivos `GRANT SELECT`, revogação de escrita direta para `authenticated` e triggers contra atualização/exclusão;
- configurações de precisão e locais autorizados, com ocorrências para localização indisponível, imprecisa e fora do local autorizado;
- contrato TypeScript de validação do futuro endpoint e testes locais.

## Limites deliberados

- não cria a aba, o card, endpoint HTTP, bucket/políticas de Storage, upload de foto ou captura de localização: isso é Fase 2/3;
- não cria, lê nem envia fotos; o bucket e as políticas de Storage seguem pendentes;
- não contém banco de horas, escala, ajuste, relatório ou fechamento;
- não implementa operação sem internet.

## Contrato de uma marcação

O navegador enviará `companyId`, `commandId`, `kind`, estado de localização e estado de foto. Quando a foto estiver coletada, também envia seu caminho previamente validado no bucket privado. `commandId` é UUID criado no clique e deve ser reutilizado exclusivamente numa nova tentativa da mesma ação. Uma repetição com o mesmo conteúdo recebe a marcação já criada; o mesmo UUID com outro conteúdo recebe conflito. O payload usado nessa comparação é montado no banco.

O horário não é recebido do navegador: `registrado_em` é preenchido por `clock_timestamp()` no banco. Para entrada/saída a foto deve estar `coletada`, `indisponivel` ou `negada`; para pausa/retorno é obrigatoriamente `nao_aplicavel`. A localização é obrigatória como tentativa em qualquer tipo de marcação e só pode estar `coletada`, `indisponivel` ou `negada`.

## Revisão obrigatória antes da homologação

1. Conferir se `portal_acesso` e `comercial_360.empresas` existem com os nomes/owners esperados.
2. Criar bucket privado, prazo de retenção, políticas de acesso e o fluxo de upload assinado da foto.
3. Confirmar os perfis que receberão `gestor_ponto` e `rh_ponto` no Ether Nexus.
4. Definir como serão cadastrados locais autorizados e como a ocorrência `local_nao_autorizado` será calculada.
5. Validar RLS, grants, triggers, concorrência e auditoria com tokens reais. O schema foi aplicado no projeto autorizado após inspeção estrutural; não avançar para integração até concluir esses testes.

## Evidência de validação no projeto autorizado

Em 16/12/2026, no projeto `servopa-integrations`, foram executados testes em transações encerradas por `ROLLBACK`, sem criar marcações de teste persistentes:

- vínculo de `suporte@grupocapuzzo.com` criado como `gestor_ponto` exclusivamente para Ether Nexus;
- grants de leitura e RLS conferidos nas sete tabelas do schema;
- idempotência: o mesmo comando devolveu a mesma marcação;
- isolamento: um segundo usuário, criado apenas dentro da transação, não leu a marcação do gestor;
- escrita direta como `authenticated` foi recusada;
- atualização e exclusão foram recusadas pelo trigger `ponto_immutable`;
- auditoria e ocorrências de câmera/localização indisponíveis foram criadas pela função e conferidas.

O advisor do Supabase não apontou falhas de segurança ou de performance no schema `ponto` após a migration `0002`. Alertas remanescentes pertencem a schemas existentes e não foram modificados.

## Pendências que bloqueiam a próxima fase funcional

- teste de concorrência com duas sessões reais não deve ser feito no banco operacional, pois exigiria persistir uma marcação de teste imutável; precisa de ambiente de teste ou de um colaborador piloto autorizado;
- bucket privado, políticas de Storage, retenção e upload assinado de fotos;
- captura real de GPS/câmera e endpoint HTTP do Portal;
- regra operacional para locais autorizados e precisão aceitável.

