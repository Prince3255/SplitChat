import http from "http";
import { Server } from "socket.io";
import dotenv from "dotenv";
import express from "express";

dotenv.config();

const app = express();
const server = http.createServer(app);

const allowedOrigins = [
  "https://splitchat.vercel.app",
  "http://localhost:5173",
];

const io = new Server(server, {
  cors: {
    origin: allowedOrigins,
    credentials: true,
    methods: ["GET", "POST"],
  },
  path: "/socket.io",
  transports: ["websocket", "polling"],
});

const userSocketMap = {};
const groups = new Map();

export function getReceiverSocketId(userId) {
  return userSocketMap[userId];
}

io.on("connection", (socket) => {
  const userId = socket.handshake.query.userId;

  if (!userId) {
    console.log("Socket connected without user ID:", socket.id);
    socket.disconnect(true);
    return;
  }

  userSocketMap[userId] = socket.id;

  console.log("User connected:", userId, socket.id);

  io.emit("getOnlineUser", Object.keys(userSocketMap));

  // ---------------------------------------
  // Group events
  // ---------------------------------------

  socket.on("join-group", (groupId) => {
    socket.join(groupId);

    const members = groups.get(groupId) || [];

    if (!members.includes(socket.id)) {
      members.push(socket.id);
    }

    groups.set(groupId, members);
  });

  socket.on("leave-group", (groupId) => {
    socket.leave(groupId);

    const members = groups.get(groupId);

    if (members) {
      const updatedMembers = members.filter((id) => id !== socket.id);

      if (updatedMembers.length === 0) {
        groups.delete(groupId);
      } else {
        groups.set(groupId, updatedMembers);
      }
    }
  });

  // ---------------------------------------
  // Incoming call
  // ---------------------------------------

  socket.on("incoming-call", (data) => {
    const receiverSocketId = userSocketMap[data.id];

    if (receiverSocketId) {
      io.to(receiverSocketId).emit("incoming-call", {
        id: data.id,
        name: data.name,
        profilePicture: data.profilePicture,
        from: data.from,
      });
    }
  });

  socket.on("already-on-call", (data) => {
    const receiverSocketId = userSocketMap[data.from];

    if (receiverSocketId) {
      io.to(receiverSocketId).emit("already-on-call", data.username);
    }
  });

  socket.on("accept-click", ({ id1, id }) => {
    const receiverSocketId = userSocketMap[id1];

    if (receiverSocketId) {
      io.to(receiverSocketId).emit("accept-click", {
        id1,
        id,
      });
    }
  });

  socket.on("decline-click", ({ id1 }) => {
    const receiverSocketId = userSocketMap[id1];

    if (receiverSocketId) {
      io.to(receiverSocketId).emit("decline-click", {
        id1,
      });
    }
  });

  // ---------------------------------------
  // WebRTC offer
  // ---------------------------------------

  socket.on("offer", (data) => {
    const receiverSocketId = userSocketMap[data.to];

    console.log("WEBRTC OFFER:", {
      from: data.callerId,
      to: data.to,
      receiverSocketId,
    });

    if (receiverSocketId) {
      io.to(receiverSocketId).emit("offer", {
        from: data.callerId,
        offer: data.offer,
      });
    } else {
      console.log("Offer receiver is not connected");
    }
  });

  // ---------------------------------------
  // WebRTC answer
  // ---------------------------------------

  socket.on("answer", (data) => {
    const callerSocketId = userSocketMap[data.to];

    console.log("WEBRTC ANSWER:", {
      from: data.id,
      to: data.to,
      callerSocketId,
    });

    if (callerSocketId) {
      io.to(callerSocketId).emit("answer", {
        from: data.id,
        answer: data.answer,
      });
    } else {
      console.log("Answer caller is not connected");
    }
  });

  // ---------------------------------------
  // WebRTC ICE candidates
  // ---------------------------------------

  socket.on("ice-candidate", (data) => {
    const targetSocketId = userSocketMap[data.id];

    console.log("ICE RECEIVED:", {
      sender: userId,
      receiver: data.id,
      targetSocketId,
      candidate: data.candidate?.candidate,
    });

    if (!targetSocketId) {
      console.log("ICE TARGET NOT CONNECTED:", data.id);
      return;
    }

    io.to(targetSocketId).emit("ice-candidate", {
      candidate: data.candidate,
    });

    console.log("ICE FORWARDED SUCCESSFULLY");
  });

  // ---------------------------------------
  // Call errors
  // ---------------------------------------

  socket.on("error-caller", (data) => {
    const targetSocketId = userSocketMap[data.to];

    if (targetSocketId) {
      io.to(targetSocketId).emit("error-caller", {
        error: data.error,
      });
    }
  });

  socket.on("error-reciever", (data) => {
    const targetSocketId = userSocketMap[data.to];

    if (targetSocketId) {
      io.to(targetSocketId).emit("error-reciever", {
        error: data.error,
      });
    }
  });

  // ---------------------------------------
  // Other application events
  // ---------------------------------------

  socket.on("delete-message", (data) => {
    const targetSocketId = userSocketMap[data.id];

    if (targetSocketId) {
      io.to(targetSocketId).emit("delete-message", {
        msgId: data.msgId,
      });
    }
  });

  // ---------------------------------------
  // End call
  // ---------------------------------------

  socket.on("end-call", (data) => {
    const receiverSocketId = userSocketMap[data.to];

    if (receiverSocketId) {
      io.to(receiverSocketId).emit("end-call");
    }
  });

  socket.on("end-call-by-caller", (data) => {
    const receiverSocketId = userSocketMap[data.to];

    if (receiverSocketId) {
      io.to(receiverSocketId).emit("end-call-by-caller");
    }
  });

  // ---------------------------------------
  // Disconnect
  // ---------------------------------------

  socket.on("disconnect", (reason) => {
    console.log("User disconnected:", userId, reason);

    if (userSocketMap[userId] === socket.id) {
      delete userSocketMap[userId];
    }

    for (const [groupId, members] of groups.entries()) {
      const updatedMembers = members.filter((id) => id !== socket.id);

      if (updatedMembers.length === 0) {
        groups.delete(groupId);
      } else {
        groups.set(groupId, updatedMembers);
      }
    }

    io.emit("getOnlineUser", Object.keys(userSocketMap));
  });
});

const PORT = process.env.PORT || 3000;

server.listen(PORT, () => {
  console.log("Socket server running on port:", PORT);
});

export { io, app, server };
