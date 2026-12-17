# Testes reais da Fase 1

Estes testes só devem ser executados em homologação, depois de aplicar a migration e cadastrar três usuários sintéticos ativos: colaborador A, colaborador B e gestor. Nunca executar no projeto operacional.

Os cenários obrigatórios são:

1. colaborador A registra uma entrada e recebe horário gerado pelo banco;
2. o mesmo `command_id` e mesmo payload retornam a mesma marcação;
3. o mesmo `command_id` e payload diferente retorna `ponto_command_conflict`;
4. duas chamadas concorrentes com o mesmo comando geram uma única marcação;
5. colaborador B não consegue ler marcações/evidências de A;
6. colaborador A não lê outra empresa;
7. gestor só lê empresas onde possui vínculo `gestor_ponto` ou `rh_ponto`;
8. `UPDATE` e `DELETE` em marcações/evidências/auditoria recebem `ponto_immutable`;
9. escrita direta por `authenticated` recebe `42501`;
10. localização negada cria ocorrência; localização com precisão acima do limite cria `localizacao_imprecisa`; fora de locais configurados cria `local_nao_autorizado`;
11. auditoria registra a marcação, mas não expõe dados de outro usuário.

Além dos cenários funcionais, executar os advisors de segurança/performance/saúde do Supabase e registrar seus resultados na documentação da Fase 1.

