# Onboarding e POPs no Portal

O catálogo de Treinamentos inclui os materiais fornecidos pela gestão em `manuais_onboarding.zip`, com títulos organizados por empresa e por cliente de BPO. São sete manuais: Grupo Capuzzo, Ether Nexus, Hortstufas, Terceiriza Fácil, Ámyna e BP Engenharia, Quattro Odontologia e 061 Eventos/MKTG. O onboarding institucional fica disponível em “Comece aqui” e nas trilhas das empresas. Os três clientes de BPO ficam na trilha da Terceiriza Fácil, identificados como clientes.

O manual de Grão não foi publicado. A empresa foi retirada da vitrine de Treinamentos e da apresentação institucional atual, conforme orientação da gestão. O histórico dos outros módulos não é alterado por essa entrega.

## Leitura e acesso

- Os documentos ficam em `src/erp/templates/treinamentos/manuais`, incorporados ao servidor pelo gerador de templates. Não há arquivos em `public`.
- O leitor `/erp/treinamentos/manuais/<id>` exige sessão do Portal e a permissão da empresa do manual. Os clientes BPO exigem a permissão da Terceiriza Fácil. O onboarding do Grupo é comum a quem já tem acesso ao Portal.
- O HTML de conteúdo passa pela mesma autorização e retorna `Cache-Control: private, no-store`. Scripts, eventos e formulários dos originais foram removidos; o leitor tem sandbox e CSP que bloqueiam scripts, formulários, navegação da janela principal e requisições de recursos externos. Fotos incorporadas são preservadas.
- A leitura completa permite usar a busca do navegador. O índice interno funciona por âncoras; os controles JavaScript dos originais não são utilizados.
- Os conteúdos cadastrados no banco pela administração continuam sendo exibidos e gerenciados pelas telas existentes. Os materiais entregues no código são identificados no catálogo e não apresentam comandos de edição/exclusão da tabela.

## Ferramentas

Os links foram verificados em 10/12/2026 nas fontes oficiais e distribuídos de acordo com as ferramentas citadas nos manuais:

- [Google Drive — treinamento e ajuda](https://support.google.com/a/users/answer/9282958?hl=pt-BR)
- [Microsoft Excel — auxílio e aprendizado](https://support.microsoft.com/pt-br/excel/)
- [Claude — projetos](https://support.claude.com/pt/articles/9519177-como-posso-criar-e-gerenciar-projetos)
- [Omie — checklist do módulo de Finanças](https://ajuda.omie.com.br/pt-BR/articles/499120-checklist-do-modulo-de-financas)
- [D4Sign — primeiros passos](https://ajuda.d4sign.com.br/primeiros-passos)
- [Conta Azul — capacitação e treinamentos](https://ajuda.contaazul.com/hc/pt-br/articles/50201270004109)
- [Simples Dental — treinamentos](https://ajuda.simplesdental.com/pt-BR/articles/11010764-treinamentos-para-clientes-simples-dental)
- [Asana — introdução](https://help.asana.com/s/article/quick-start-guide-to-asana?language=pt_BR)

Esses links abrem o conteúdo oficial do fornecedor. Não criam contas, inscrições ou integrações automáticas.

## Atualizar o pacote

Extraia o ZIP em uma pasta temporária e execute `node tools/erp/importar_onboarding.mjs <pasta>`; revise os HTMLs gerados e rode `node tools/erp/gerar_templates.mjs`. O script aplica a transformação mecânica, mas uma nova edição do material deve ser revisada antes da publicação. Os testes de `tests/treinamentos-onboarding.test.mjs` cobrem conteúdo executável, índice/fotos e distribuição do catálogo por permissão.
