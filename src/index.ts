import "reflect-metadata";
import "dotenv/config";
import { AppDataSource } from "./data-source";
import { User } from "./entities/User";
import express = require('express');
const cors = require('cors');
import routes from "./routes";
import { createServer } from "http";
import { initSocket } from "./libs/socket";
import ChatService from "./service/ChatService";
import bodyParser = require("body-parser");

AppDataSource.initialize()
  .then(async () => {
    const app = express();
    const PORT = process.env.PORT || 5000;

    app.use(
      cors({
        credentials: true,
        origin: "*",
        methods: ["GET", "POST", "PATCH", "DELETE"],
        allowedHeaders: ["Origin", "Content-Type", "Authorization", "Accept"],
      })
    );

    app.get("/", (req, res) => {
      res.send(`Hello, World! Express on Railways`);
    });

    app.use(bodyParser.json({ limit: '10mb' }));
    app.use(bodyParser.urlencoded({ limit: '10mb', extended: true }));
    app.use(express.json());
    app.use("/api/v1", routes);

    // WAJIB httpServer.listen, bukan app.listen: kalau app.listen dibiarkan,
    // REST tetap normal tapi Socket.IO menempel pada server yang tidak pernah
    // mendengarkan port, jadi tidak ada satu pun koneksi yang masuk.
    const httpServer = createServer(app);
    initSocket(
      httpServer,
      (conversationId, userId) => ChatService.isParticipant(conversationId, userId),
      async (userId, at) => {
        await AppDataSource.getRepository(User).update(userId, { last_seen_at: at });
      }
    );

    httpServer.listen(PORT, () => {
      console.log(`Server is running on http://localhost:${PORT}`);
    });

    app.get("/test", (req, res) => {
      res.send("Test route is working!");
    });
    
  })
  .catch((error) => console.log(error));
