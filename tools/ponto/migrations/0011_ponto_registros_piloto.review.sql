-- Enquanto o módulo estiver em validação, toda marcação é inequivocamente identificada como piloto.
BEGIN;
ALTER TABLE ponto.marcacoes ADD COLUMN piloto boolean NOT NULL DEFAULT true;
COMMENT ON COLUMN ponto.marcacoes.piloto IS 'Registro de validação do marcador de ponto; não destinado à folha ou ao controle oficial.';
COMMIT;

