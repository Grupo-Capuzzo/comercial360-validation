# Publicação do módulo Ponto

## Regra de comprovação

Merge na `main`, build aprovado e preview de PR não comprovam publicação em produção. O comentário automático `Hostinger preview` aponta para uma prévia temporária da branch, removida quando o PR é fechado.

Para considerar o Ponto publicado, o registro da Hostinger precisa mostrar o deploy concluído e o SHA da fonte igual ao commit aprovado. Depois, a rota real do Ponto deve ser aberta e a interface alterada precisa ser conferida.

## Procedimento de produção conhecido

1. Confirmar o merge do commit aprovado em `main`.
2. Na conta Hostinger já existente, abrir a Web App que atende `portal.grupocapuzzo.com.br`.
3. Conferir que a fonte é o repositório `Grupo-Capuzzo/comercial360-validation` e a branch `main`.
4. Publicar a fonte atual do GitHub. Registrar o ID, o status e o SHA que a Hostinger efetivamente serviu. Não selecionar uma fonte anterior ou uma restauração.
5. Abrir o Portal autenticado e validar a rota `/ponto/eedb1f91-0f95-4072-a80c-ff216f97e8de`. Para esta correção, a aba Equipe deve classificar a precisão como boa, aproximada ou baixa e explicar que precisão acima de 300 m não comprova presença física.

O procedimento genérico de publicação da Web App também consta em `docs/ASSESSORIA_HTTP500.md`, na seção “Aplicação na Hostinger após autorização”.

## Histórico verificado do Ponto

- As PRs #97, #98, #99 e #100 foram mescladas. O registro da PR #100 mostra verificação por navegação no Portal após o merge, mas não registra ação de deploy no hPanel. A declaração anterior de publicação não tinha evidência de deploy vinculada.
- As PRs #101 e #103 receberam comentários automáticos da Hostinger com URLs de **preview** e SHAs de branch. Os comentários dizem que essas prévias são removidas ao fechar o PR; não são registros de produção.
- A PR #103 foi mesclada na `main` no commit `6a45513b5e3853b9d3f13adcff860d819c17e883`.
- Imediatamente após o merge, a rota real ainda mostrava o texto anterior de localização. Depois, em uma nova leitura do Portal, a Equipe passou a mostrar “Baixa precisão (aprox. 5.000 m)” e “Essa localização não comprova presença física”, além da classificação aproximada para 115 m. Isso confirma que a correção da interface está servida no Portal. O hPanel continua sem sessão autenticada, então o ID e o SHA internos do deploy não foram consultados.

## Acesso e bloqueios

O GitHub conectado permite consultar e mesclar PRs, mas não oferece uma ação de deploy da Web App da Hostinger. Os workflows do repositório não publicam em produção. Sem uma sessão autenticada no hPanel ou uma integração de publicação autorizada, parar após o merge e solicitar autenticação; não chamar o preview de produção nem declarar publicação concluída.

Não criar uma nova Web App, alterar variáveis, credenciais, banco, migrations ou configuração de hospedagem para contornar esse bloqueio.
