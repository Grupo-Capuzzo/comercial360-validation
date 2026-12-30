# Publicação do módulo Ponto

## Regra de comprovação

Merge na `main`, build aprovado e preview de PR não comprovam publicação em produção. O comentário automático `Hostinger preview` aponta para uma prévia temporária da branch, removida quando o PR é fechado.

Para considerar o Ponto publicado, o registro da Hostinger precisa mostrar o deploy concluído e o SHA da fonte igual ao commit aprovado. Depois, a rota real do Ponto deve ser aberta e a interface alterada precisa ser conferida.

## Procedimento de produção conhecido

1. Confirmar o merge do commit aprovado em `main`.
2. Na conta Hostinger já existente, abrir a Web App que atende `portal.grupocapuzzo.com.br`.
3. Conferir que a fonte é o repositório `Grupo-Capuzzo/comercial360-validation` e a branch `main`.
4. Publicar a fonte atual do GitHub. Registrar o ID, o status e o SHA que a Hostinger efetivamente serviu. Não selecionar uma fonte anterior ou uma restauração.
5. Abrir o Portal autenticado e validar `/erp/inicio`, o card corporativo Ponto e a rota `/ponto`. O endereço legado `/ponto/<empresa>` deve redirecionar com segurança para `/ponto`, que resolve o vínculo funcional do usuário autenticado.

O procedimento genérico de publicação da Web App também consta em `docs/ASSESSORIA_HTTP500.md`, na seção “Aplicação na Hostinger após autorização”.

## Histórico verificado do Ponto

- As PRs #97, #98, #99 e #100 foram mescladas. O registro da PR #100 mostra verificação por navegação no Portal após o merge, mas não registra ação de deploy no hPanel. A declaração anterior de publicação não tinha evidência de deploy vinculada.
- As PRs #101 e #103 receberam comentários automáticos da Hostinger com URLs de **preview** e SHAs de branch. Os comentários dizem que essas prévias são removidas ao fechar o PR; não são registros de produção.
- A PR #103 foi mesclada na `main` no commit `6a45513b5e3853b9d3f13adcff860d819c17e883`.
- Imediatamente após o merge, a rota real ainda mostrava o texto anterior de localização. Depois, em uma nova leitura do Portal, a Equipe passou a mostrar “Baixa precisão (aprox. 5.000 m)” e “Essa localização não comprova presença física”, além da classificação aproximada para 115 m. Isso confirma que a correção da interface está servida no Portal. O hPanel continua sem sessão autenticada, então o ID e o SHA internos do deploy não foram consultados.

## Acesso e bloqueios

O GitHub conectado permite consultar e mesclar PRs, mas não oferece uma ação de deploy da Web App da Hostinger. Os workflows do repositório não publicam em produção. Sem uma sessão autenticada no hPanel ou uma integração de publicação autorizada, parar após o merge e solicitar autenticação; não chamar o preview de produção nem declarar publicação concluída.

Não criar uma nova Web App, alterar variáveis, credenciais, banco, migrations ou configuração de hospedagem para contornar esse bloqueio.

## Modo de teste isolado

- A autorização do modo de teste é verificada no servidor pelo e-mail autenticado `projetos@grupocapuzzo.com`, pela empresa Ether Nexus e pelo vínculo ativo do usuário.
- Os registros de teste ficam em `ponto.marcacoes_teste`, com unicidade por usuário, empresa, sessão, dia de Brasília e tipo de marcação. A tabela é imutável e não alimenta consultas reais.
- Fotos de teste continuam no bucket privado `ponto-evidencias`, em caminhos separados por usuário, empresa, `teste` e sessão. A política de upload exige a autorização de teste no banco.
- O IndexedDB mantém a sessão e a fila offline separadas por modo e sessão; registros antigos sem modo continuam sendo tratados como reais.
- `Reiniciar teste` abre uma sessão nova sem apagar filas ou evidências antigas. Registros pendentes de sessões anteriores continuam identificados como teste e sincronizam pelo endpoint de teste.
- A aba Equipe no modo de teste consulta apenas o painel e os detalhes de teste; os registros não entram nos indicadores reais nem no CSV real.

## Verificações funcionais da interface

- A aba Equipe atualiza a cada 60 segundos enquanto está visível e mantém os filtros e o painel de detalhes abertos.
- Para validar câmera, localização e fila offline de ponta a ponta, é necessária a sessão autenticada `projetos@grupocapuzzo.com` em dispositivo com câmera e localização; testes automatizados locais não substituem essa validação física.

## Registro desta atualização

- A migration `20261228214025_ponto_modo_teste_isolado` foi aplicada no projeto operacional confirmado.
- Validações no banco: autorização do login e da empresa previstos, leitura RLS restrita, sem permissão de escrita direta na tabela de teste, bucket privado, sequência completa e idempotência, bloqueio de segunda entrada/saída, horário offline original, e uma única vencedora em duas chamadas concorrentes.
- As verificações de sequência, idempotência, autorização e horário offline foram executadas em uma transação revertida, sem manter marcações de teste de ensaio. O teste de concorrência com duas sessões simultâneas ainda está pendente.
- Webcam e GPS reais, sincronização/recuperação da fila IndexedDB no navegador e consulta de fotos pela sessão gestora ainda exigem validação física no Portal; testes automatizados não comprovam hardware nem o ciclo real de rede.


## Destino operacional Supabase (verificado em 29/12/2026)

O Portal publicado aponta para a organização **Grupo Capuzzo** (zcgyhbzebilirfbiwgke), projeto **gc-core** (skpromvricuypwordhwe). A referência da organização identifica a organização; a referência do projeto identifica o banco/serviços usados pelo Portal. Confirme ambas antes de executar migrations ou recuperar evidências. O projeto antigo servopa-integrations (umvldqzzliqmgkvoedyd) não é o destino atual do Portal; não aplique nele correções do Ponto por suposição.

A migration 20261229185911_ponto_gc_core_sincronizacao foi aplicada e registrada no gc-core. Para recuperar evidências históricas, verifique sempre os caminhos já referenciados por ponto.evidencias_marcacao, mantenha o bucket ponto-evidencias privado e preserve os objetos originais no projeto de origem.

## Acesso corporativo do Ponto

- O ponto de entrada canônico é `/ponto`, acessível pela autenticação existente do Portal. A página inicial `/erp/inicio` apresenta o card corporativo, sem depender de acesso ao Ether Nexus ou de permissão em módulos de empresa.
- `ponto.identidade_corporativa()` (migration `20261230165517_ponto_acesso_corporativo`) consulta, com `SECURITY INVOKER` e RLS, somente os vínculos ativos do usuário autenticado. Ela retorna a empresa quando há exatamente um vínculo; sem vínculo ou com vínculos ambíguos, o frontend mostra orientação e não escolhe uma empresa por conta própria.
- A função foi aplicada e registrada em `supabase_migrations.schema_migrations` no projeto operacional `gc-core`. Foi verificado `search_path` vazio, execução negada a `anon` e concedida a `authenticated`.
- O acesso à aba Equipe continua baseado nas permissões específicas de Ponto existentes, com escopo empresarial. A centralização da entrada não concede automaticamente acesso de gestão aos demais vínculos ou empresas.
- Links antigos para `/ponto/<empresa>` e para o módulo Ponto dentro do Ether Nexus redirecionam para a rota corporativa. A antiga prévia visual `/ponto-piloto` também direciona ao módulo real para não apresentar registros demonstrativos.
- Os registros reais e de teste, a fila offline, as fotos e as demais evidências não foram modificados pela centralização.
