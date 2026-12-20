import { setOnlineUsers } from "../redux/user/userSlice";
import { io } from "socket.io-client";

const BASE_URL =
  import.meta.env.VITE_NODE_ENV === "development"
    ? "http://localhost:3000"
    : import.meta.env.VITE_SOCKET_API_URL;

let socket = null;

export const connectSocket = (userId) => (dispatch) => {
  if (socket) {
    if (!socket.connected) {
      socket.connect();
    }
    return socket;
  }

  socket = io(BASE_URL, {
    path: "/socket.io",
    query: { userId },
    transports: ["websocket", "polling"],
    withCredentials: true,
  });

  socket.on("getOnlineUser", (users) => {
    dispatch(setOnlineUsers(users));
  });

  return socket;
};

export const disconnectSocket = () => {
  if (socket) {
    socket.disconnect();
    socket = null;
  }
};

export const getSocket = () => socket;
