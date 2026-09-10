import { MigrationInterface, QueryRunner } from "typeorm";

// Tabel untuk fitur chat: percakapan (DM & grup), pesertanya, dan pesannya.
//
// Ditulis idempoten (IF NOT EXISTS / cek dulu sebelum ADD CONSTRAINT) mengikuti
// migration sebelumnya, karena di environment non-production `synchronize: true`
// masih aktif sehingga tabelnya bisa sudah lebih dulu dibuat otomatis TypeORM.
export class Migration1788855307774 implements MigrationInterface {
    name = 'Migration1788855307774'

    // Menambahkan constraint hanya kalau namanya belum terpakai di tabel itu.
    private async addConstraint(
        queryRunner: QueryRunner,
        table: string,
        constraintName: string,
        definition: string
    ): Promise<void> {
        await queryRunner.query(`
            DO $$
            BEGIN
                IF NOT EXISTS (
                    SELECT 1 FROM pg_constraint
                    WHERE conname = '${constraintName}'
                      AND conrelid = '${table}'::regclass
                ) THEN
                    ALTER TABLE "${table}" ADD CONSTRAINT "${constraintName}" ${definition};
                END IF;
            END $$;
        `);
    }

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`
            CREATE TABLE IF NOT EXISTS "conversations" (
                "id" SERIAL NOT NULL,
                "is_group" boolean NOT NULL DEFAULT false,
                "name" character varying(100),
                "dm_key" character varying(64),
                "created_at" TIMESTAMP NOT NULL DEFAULT NOW(),
                "last_message_at" TIMESTAMP NOT NULL DEFAULT NOW(),
                "createdById" integer,
                CONSTRAINT "PK_conversations" PRIMARY KEY ("id")
            )
        `);

        await queryRunner.query(`
            CREATE TABLE IF NOT EXISTS "conversation_participants" (
                "id" SERIAL NOT NULL,
                "last_read_message_id" integer,
                "joined_at" TIMESTAMP NOT NULL DEFAULT NOW(),
                "conversationId" integer,
                "userId" integer,
                CONSTRAINT "PK_conversation_participants" PRIMARY KEY ("id")
            )
        `);

        await queryRunner.query(`
            CREATE TABLE IF NOT EXISTS "messages" (
                "id" SERIAL NOT NULL,
                "content" character varying(1000),
                "image" character varying,
                "client_id" character varying(64),
                "created_at" TIMESTAMP NOT NULL DEFAULT NOW(),
                "conversationId" integer,
                "senderId" integer,
                CONSTRAINT "PK_messages" PRIMARY KEY ("id")
            )
        `);

        // Inilah yang benar-benar mencegah DM ganda saat dua request datang bersamaan.
        await queryRunner.query(
            `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_conversations_dm_key" ON "conversations" ("dm_key")`
        );
        await queryRunner.query(
            `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_conversation_participant" ON "conversation_participants" ("conversationId", "userId")`
        );
        await queryRunner.query(
            `CREATE INDEX IF NOT EXISTS "IDX_message_conversation_id" ON "messages" ("conversationId", "id")`
        );

        await this.addConstraint(
            queryRunner,
            "conversations",
            "FK_conversations_created_by",
            `FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE`
        );
        await this.addConstraint(
            queryRunner,
            "conversation_participants",
            "FK_participants_conversation",
            `FOREIGN KEY ("conversationId") REFERENCES "conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE`
        );
        await this.addConstraint(
            queryRunner,
            "conversation_participants",
            "FK_participants_user",
            `FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE`
        );
        await this.addConstraint(
            queryRunner,
            "messages",
            "FK_messages_conversation",
            `FOREIGN KEY ("conversationId") REFERENCES "conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE`
        );
        await this.addConstraint(
            queryRunner,
            "messages",
            "FK_messages_sender",
            `FOREIGN KEY ("senderId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE`
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        // Urutannya dibalik: messages dan participants menunjuk ke conversations.
        await queryRunner.query(`DROP TABLE IF EXISTS "messages"`);
        await queryRunner.query(`DROP TABLE IF EXISTS "conversation_participants"`);
        await queryRunner.query(`DROP TABLE IF EXISTS "conversations"`);
    }
}
