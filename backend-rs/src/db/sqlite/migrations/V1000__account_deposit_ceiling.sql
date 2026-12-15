-- A PEA's stated contribution ceiling (PostgreSQL V1000__account_deposit_ceiling, fork-only).
-- Nullable: no value means the regulatory default applies (frontend constant).
ALTER TABLE account ADD COLUMN deposit_ceiling TEXT
    CONSTRAINT ck_account_deposit_ceiling CHECK ((deposit_ceiling IS NULL) OR (dec_cmp(deposit_ceiling, '0') > 0));
