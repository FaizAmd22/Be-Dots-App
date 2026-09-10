import { MigrationInterface, QueryRunner } from "typeorm";

// Tabel untuk fitur "hapus pesan untuk saya".
export class Migration1788927423854 implements MigrationInterface {
    name = 'Migration1788927423854'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`
            CREATE TABLE IF NOT EXISTS "message_deletions" (
                "id" SERIAL NOT NULL,
                "created_at" TIMESTAMP NOT NULL DEFAULT NOW(),
                "messageId" integer,
                "userId" integer,
                CONSTRAINT "PK_message_deletions" PRIMARY KEY ("id")
            )
        `);

        // Mencegah satu pesan tercatat dua kali untuk orang yang sama.
        await queryRunner.query(
            `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_message_deletion" ON "message_deletions" ("messageId", "userId")`
        );

        await queryRunner.query(`
            DO \$\$
            BEGIN
                IF NOT EXISTS (
                    SELECT 1 FROM pg_constraint
                    WHERE conname = 'FK_message_deletions_message'
                      AND conrelid = 'message_deletions'::regclass
                ) THEN
                    ALTER TABLE "message_deletions"
                        ADD CONSTRAINT "FK_message_deletions_message"
                        FOREIGN KEY ("messageId") REFERENCES "messages"("id") ON DELETE CASCADE ON UPDATE CASCADE;
                END IF;

                IF NOT EXISTS (
                    SELECT 1 FROM pg_constraint
                    WHERE conname = 'FK_message_deletions_user'
                      AND conrelid = 'message_deletions'::regclass
                ) THEN
                    ALTER TABLE "message_deletions"
                        ADD CONSTRAINT "FK_message_deletions_user"
                        FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
                END IF;
            END \$\$;
        `);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP TABLE IF EXISTS "message_deletions"`);
    }
}
