import "reflect-metadata";
import "dotenv/config";
import { DataSource } from "typeorm";

export const AppDataSource = new DataSource({
    type: "postgres",
    host: process.env.POSTGRES_HOST,
    port: Number(process.env.POSTGRES_PORT),
    username: process.env.POSTGRES_USER,
    password: process.env.POSTGRES_PASSWORD,
    database: process.env.POSTGRES_DATABASE,
    ssl: process.env.POSTGRES_SSL === "true" ? { rejectUnauthorized: false } : false,
    synchronize: process.env.NODE_ENV !== "production",
    logging: false,
    entities: process.env.NODE_ENV === "production"
    ? ["build/entities/*.js"]
    : ["src/entities/*.ts"],
    migrations: process.env.NODE_ENV === "production"
    ? ["build/migrations/*.js"]
    : ["src/migrations/*.ts"],
})
