import React, { useEffect, useRef, useState } from "react";
import { getSocket } from "../util/socketAction";
import { Button } from "flowbite-react";
import { useLocation, useNavigate } from "react-router-dom";
import { useDispatch, useSelector } from "react-redux";
import { AiOutlineAudioMuted } from "react-icons/ai";
import { CiMicrophoneOn, CiVideoOn, CiVideoOff } from "react-icons/ci";
import { FcEndCall } from "react-icons/fc";
import { setCalling } from "../redux/user/userSlice";
import { MdOutlineFlipCameraIos } from "react-icons/md";
import toast from "react-hot-toast";

export default function Call() {
  const [mute, setMute] = useState(false);
  const [video, setVideo] = useState(true);
  const [camera, setCamera] = useState(false);
  const [backCamera, setBackCamera] = useState(false);
  const socket = getSocket();
  const videoGrid = useRef();
  const userVideo = useRef();
  const remoteVideo = useRef();
  const pc = useRef();
  const localStream = useRef();
  const pcReady = useRef(null);
  const pendingOffer = useRef(null);
  const pendingRemoteCandidates = useRef([]);
  const location = useLocation();
  const { id1, isCaller } = location.state || {};
  const user = useSelector((state) => state.user);
  const navigate = useNavigate();
  const dispatch = useDispatch();

  useEffect(() => {
    if (!id1) {
      navigate(window.history.length > 1 ? -1 : "/chat");
    }
  }, [id1, navigate]);

  const processPendingCandidates = async () => {
    if (!pc.current?.remoteDescription) return;

    const candidates = [...pendingRemoteCandidates.current];
    pendingRemoteCandidates.current = [];

    for (const candidate of candidates) {
      try {
        await pc.current.addIceCandidate(new RTCIceCandidate(candidate));
      } catch (error) {
        console.error("Pending ICE error:", error);
      }
    }
  };

  const startStream = async () => {
    try {
      // 1. Get camera and microphone access
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: {
          facingMode: camera ? "environment" : "user",
        },
      });

      localStream.current = stream;

      if (userVideo.current) {
        userVideo.current.srcObject = stream;
        userVideo.current.play().catch(console.error);
      }

      // Enable microphone
      stream.getAudioTracks().forEach((track) => {
        track.enabled = true;
      });

      if (!stream.getAudioTracks().length) {
        toast.error("Microphone not detected.");
      }

      // 2. Detect available cameras
      const devices = await navigator.mediaDevices.enumerateDevices();

      const videoDevices = devices.filter(
        (device) => device.kind === "videoinput",
      );

      const hasBackCamera = videoDevices.some((device) => {
        const label = device.label.toLowerCase();

        return label.includes("back") || label.includes("environment");
      });

      setBackCamera(hasBackCamera);

      // 3. Create peer connection
      const peerConnection = new RTCPeerConnection({
        iceServers: [
          {
            urls: "stun:stun.l.google.com:19302",
          },
        ],
      });

      pc.current = peerConnection;

      // 4. Add local tracks
      stream.getTracks().forEach((track) => {
        peerConnection.addTrack(track, stream);
      });

      // 5. Monitor WebRTC connection
      peerConnection.onconnectionstatechange = () => {
        console.log("WebRTC connection state:", peerConnection.connectionState);
      };

      peerConnection.oniceconnectionstatechange = () => {
        console.log("ICE connection state:", peerConnection.iceConnectionState);
      };

      peerConnection.onsignalingstatechange = () => {
        console.log("Signaling state:", peerConnection.signalingState);
      };

      // 6. Send ICE candidates to the other user
      peerConnection.onicecandidate = (event) => {
        if (event.candidate) {
          console.log("Sending ICE candidate");

          socket.emit("ice-candidate", {
            candidate: event.candidate,
            id: id1,
          });
        }
      };

      // 7. Receive remote audio/video
      peerConnection.ontrack = async (event) => {
        console.log("REMOTE TRACK RECEIVED:", event.track.kind);

        const remoteStream = event.streams[0] || new MediaStream([event.track]);

        if (remoteVideo.current) {
          remoteVideo.current.srcObject = remoteStream;

          try {
            await remoteVideo.current.play();
          } catch (error) {
            console.error("Remote playback error:", error);
          }
        }
      };

      // Peer connection is ready
      pcReady.current = true;

      console.log("Peer connection initialized successfully");

      // 8. Caller creates and sends offer
      if (isCaller) {
        console.log("Creating WebRTC offer...");

        const offer = await peerConnection.createOffer();

        await peerConnection.setLocalDescription(offer);

        socket.emit("offer", {
          to: id1,
          offer: peerConnection.localDescription,
          callerId: user?.currentUser?._id,
        });

        console.log("Offer sent successfully");
      }

      // 9. Process offer if receiver received it early
      if (pendingOffer.current && !isCaller) {
        console.log("Processing previously received offer");

        const offer = pendingOffer.current;
        pendingOffer.current = null;

        await processOffer(offer);
      }

      // 10. Process ICE candidates received early
      if (peerConnection.remoteDescription) {
        const pendingCandidates = pendingRemoteCandidates.current;

        pendingRemoteCandidates.current = [];

        for (const candidate of pendingCandidates) {
          try {
            await peerConnection.addIceCandidate(
              new RTCIceCandidate(candidate),
            );
          } catch (error) {
            console.error("Error adding pending ICE candidate:", error);
          }
        }
      }
    } catch (error) {
      console.error("Error starting video call:", error);

      toast.error(`Failed to access camera/microphone: ${error.message}`);

      if (socket) {
        socket.emit(isCaller ? "error-caller" : "error-reciever", {
          to: id1,
          error: "Failed to access camera/microphone",
        });
      }

      if (localStream.current) {
        localStream.current.getTracks().forEach((track) => {
          track.stop();
        });

        localStream.current = null;
      }

      pcReady.current = false;

      if (pc.current) {
        pc.current.close();
        pc.current = null;
      }

      navigate("/chat");
    }
  };

  const handleMute = () => {
    if (localStream.current && localStream.current.getAudioTracks().length) {
      localStream.current
        .getAudioTracks()
        .forEach((track) => (track.enabled = mute));
      setMute(!mute);
    } else {
      toast.error("No audio track available to mute.");
    }
  };

  const handleVideo = () => {
    if (localStream.current && localStream.current.getVideoTracks().length) {
      const enabled = !video;
      localStream.current
        .getVideoTracks()
        .forEach((track) => (track.enabled = enabled));
      setVideo(enabled);
    } else {
      toast.error("No video track available to toggle.");
    }
  };

  const flipCamera = async () => {
    if (!backCamera || !pc.current) return;
    setCamera((prev) => !prev);

    // Stop existing tracks to release the camera
    if (localStream.current) {
      localStream.current.getTracks().forEach((track) => track.stop());
    }

    try {
      const constraints = {
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: {
          facingMode: !camera ? "environment" : "user",
        },
      };
      const newStream = await navigator.mediaDevices
        .getUserMedia(constraints)
        .catch((error) => {
          if (
            error.name === "OverconstrainedError" ||
            error.message.includes("video source")
          ) {
            console.warn(
              "Requested facingMode not available, falling back to default camera.",
            );
            return navigator.mediaDevices.getUserMedia({
              audio: constraints.audio,
              video: true,
            });
          }
          throw error;
        });

      localStream.current = newStream;
      userVideo.current.srcObject = newStream;

      const senders = pc.current.getSenders();
      const videoTrack = newStream.getVideoTracks()[0];
      const audioTrack = newStream.getAudioTracks()[0];
      const videoSender = senders.find(
        (sender) => sender.track?.kind === "video",
      );
      const audioSender = senders.find(
        (sender) => sender.track?.kind === "audio",
      );

      if (videoSender && videoTrack) {
        await videoSender.replaceTrack(videoTrack);
      }
      if (audioTrack && audioSender) {
        await audioSender.replaceTrack(audioTrack);
      }
      if (mute) {
        setMute((prevMute) => !prevMute);
        handleMute();
      }
    } catch (error) {
      toast.error(`Failed to flip camera: ${error.message}`);
      console.error("Error flipping camera:", error);
    }
  };

  useEffect(() => {
    startStream();

    socket.on("offer", handleOffer);
    socket.on("answer", handleAnswer);
    socket.on("ice-candidate", handleRemoteIce);
    socket.on("end-call", handleCallEnd);
    socket.on("error-caller", handleCallerError);

    return () => {
      if (localStream.current) {
        localStream.current.getTracks().forEach((track) => track.stop());
      }
      pc?.current?.close();
      socket.off("offer", handleOffer);
      socket.off("answer", handleAnswer);
      socket.off("ice-candidate", handleRemoteIce);
      socket.off("end-call", handleCallEnd);
      socket.off("error-caller", handleCallerError);
    };
  }, []);

  const handleCallerError = (data) => {
    toast.error(data.error);
    if (localStream.current) {
      localStream.current.getTracks().forEach((track) => track.stop());
    }
    pc?.current?.close();
    socket.off("offer", handleOffer);
    socket.off("answer", handleAnswer);
    socket.off("ice-candidate", handleRemoteIce);
    socket.off("end-call", handleCallEnd);
    socket.off("error-caller", handleCallerError);
    navigate(window.history.length > 1 ? -1 : "/chat");
  };

  const handleOffer = async (offer) => {
    if (!pc.current) {
      console.log("Peer connection not ready. Saving offer.");
      pendingOffer.current = offer;
      return;
    }

    await processOffer(offer);
  };

  const processOffer = async (offer) => {
    try {
      if (!pc.current) {
        pendingOffer.current = offer;
        return;
      }

      await pc.current.setRemoteDescription(
        new RTCSessionDescription(offer.offer),
      );

      // Process candidates received before the offer
      const pendingCandidates = pendingRemoteCandidates.current;

      pendingRemoteCandidates.current = [];

      for (const candidate of pendingCandidates) {
        try {
          await pc.current.addIceCandidate(new RTCIceCandidate(candidate));
        } catch (error) {
          console.error("Error adding pending ICE:", error);
        }
      }

      const answer = await pc.current.createAnswer();

      await pc.current.setLocalDescription(answer);

      socket.emit("answer", {
        to: offer.from,
        id: user?.currentUser?._id,
        answer: pc.current.localDescription,
      });

      console.log("Answer sent successfully");
    } catch (error) {
      console.error("Error processing offer:", error);
    }
  };

  const handleAnswer = async (data) => {
    try {
      if (!pc.current) {
        console.error("Peer connection not initialized");
        return;
      }

      await pc.current.setRemoteDescription(
        new RTCSessionDescription(data.answer),
      );

      await processPendingCandidates();

      console.log("Remote answer successfully applied");
    } catch (error) {
      console.error("Error handling answer:", error);
    }
  };

  const handleRemoteIce = async (data) => {
    if (!data?.candidate) return;

    if (!pc.current || !pc.current.remoteDescription) {
      pendingRemoteCandidates.current.push(data.candidate);
      console.log("ICE candidate stored for later");
      return;
    }

    try {
      await pc.current.addIceCandidate(new RTCIceCandidate(data.candidate));

      console.log("Remote ICE candidate added");
    } catch (error) {
      console.error("Error adding remote ICE candidate:", error);
    }
  };

  const handleCallEnd = () => {
    try {
      if (localStream.current) {
        localStream.current.getTracks().forEach((track) => track.stop());
      }
      pc.current?.close();
      dispatch(setCalling(false));
      navigate(window.history.length > 1 ? -1 : "/chat");
    } catch (error) {
      console.error("Error ending call:", error);
    }
  };

  const handleEndCall = () => {
    try {
      if (localStream.current) {
        localStream.current.getTracks().forEach((track) => track.stop());
      }
      socket.emit("end-call", { to: id1 });
      dispatch(setCalling(false));
      pc.current?.close();
      navigate(window.history.length > 1 ? -1 : "/chat");
    } catch (error) {
      console.error("Error ending call:", error);
    }
  };

  return (
    <div className="flex min-h-dvh flex-col bg-gray-950">
      <div
        ref={videoGrid}
        className="grid flex-1 grid-cols-1 gap-3 p-3 md:grid-cols-2"
      >
        <video
          muted
          autoPlay
          playsInline
          className="h-[38dvh] w-full rounded-xl bg-black object-cover md:h-[calc(100dvh-100px)]"
          ref={userVideo}
        />

        <video
          autoPlay
          playsInline
          className="h-[38dvh] w-full rounded-xl bg-black object-cover md:h-[calc(100dvh-100px)]"
          ref={remoteVideo}
        />
      </div>
      <div className="flex justify-center gap-4 bg-gray-900 p-4">
        <div className="p-4 bg-gray-800 flex justify-center gap-4">
          <Button
            className="p-3 rounded-full text-white"
            size="sm"
            onClick={handleEndCall}
          >
            <FcEndCall className="text-2xl" />
          </Button>
          <Button
            className="p-3 bg-gray-600 rounded-full text-white"
            size="sm"
            onClick={handleVideo}
          >
            {video ? (
              <CiVideoOn className="text-2xl" />
            ) : (
              <CiVideoOff className="text-2xl" />
            )}
          </Button>
          {backCamera && (
            <Button
              className="p-3 bg-gray-600 rounded-full text-white"
              size="sm"
              onClick={flipCamera}
            >
              <MdOutlineFlipCameraIos className="text-2xl" />
            </Button>
          )}
          <Button
            className="p-3 bg-gray-600 rounded-full text-white"
            size="sm"
            onClick={handleMute}
          >
            {mute ? (
              <AiOutlineAudioMuted className="text-2xl" />
            ) : (
              <CiMicrophoneOn className="text-2xl" />
            )}
          </Button>
        </div>
      </div>
    </div>
  );
}
