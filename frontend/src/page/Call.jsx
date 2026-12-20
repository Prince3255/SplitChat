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

  const userVideo = useRef(null);
  const remoteVideo = useRef(null);
  const pc = useRef(null);
  const localStream = useRef(null);

  const pendingOffer = useRef(null);
  const pendingRemoteCandidates = useRef([]);
  const mounted = useRef(false);
  const callEnded = useRef(false);

  const location = useLocation();
  const { id1, isCaller } = location.state || {};

  const user = useSelector((state) => state.user);
  const navigate = useNavigate();
  const dispatch = useDispatch();

  // --------------------------------------------------
  // 1. Validate call information
  // --------------------------------------------------

  useEffect(() => {
    if (!id1 || !socket) {
      navigate("/chat", { replace: true });
    }
  }, [id1, socket, navigate]);

  // --------------------------------------------------
  // 2. Process queued ICE candidates
  // --------------------------------------------------

  const processPendingCandidates = async () => {
    const peer = pc.current;

    if (!peer || !peer.remoteDescription) return;

    const candidates = [...pendingRemoteCandidates.current];
    pendingRemoteCandidates.current = [];

    for (const candidate of candidates) {
      try {
        await peer.addIceCandidate(new RTCIceCandidate(candidate));

        console.log("Pending ICE candidate added");
      } catch (error) {
        console.error("Pending ICE candidate error:", error);
      }
    }
  };

  // --------------------------------------------------
  // 3. Process received WebRTC offer
  // --------------------------------------------------

  const processOffer = async (offerData) => {
    try {
      const peer = pc.current;

      if (!peer) {
        pendingOffer.current = offerData;
        return;
      }

      if (peer.signalingState !== "stable") {
        console.warn(
          "Cannot process offer. Current signaling state:",
          peer.signalingState,
        );
        return;
      }

      await peer.setRemoteDescription(
        new RTCSessionDescription(offerData.offer),
      );

      console.log("Remote offer successfully applied");

      await processPendingCandidates();

      const answer = await peer.createAnswer();

      await peer.setLocalDescription(answer);

      socket.emit("answer", {
        to: offerData.from,
        id: user?.currentUser?._id,
        answer: peer.localDescription,
      });

      console.log("Answer sent successfully");
    } catch (error) {
      console.error("Error processing offer:", error);
    }
  };

  // --------------------------------------------------
  // 4. Handle incoming offer
  // --------------------------------------------------

  const handleOffer = async (offerData) => {
    console.log("Offer received:", offerData);

    if (!pc.current) {
      console.log("Peer connection not ready. Saving offer.");

      pendingOffer.current = offerData;
      return;
    }

    await processOffer(offerData);
  };

  // --------------------------------------------------
  // 5. Handle incoming answer
  // --------------------------------------------------

  const handleAnswer = async (data) => {
    try {
      const peer = pc.current;

      if (!peer) {
        console.error("Peer connection not initialized");
        return;
      }

      if (peer.signalingState !== "have-local-offer") {
        console.warn(
          "Unexpected answer. Signaling state:",
          peer.signalingState,
        );
        return;
      }

      await peer.setRemoteDescription(new RTCSessionDescription(data.answer));

      await processPendingCandidates();

      console.log("Remote answer successfully applied");
    } catch (error) {
      console.error("Error handling answer:", error);
    }
  };

  // --------------------------------------------------
  // 6. Handle incoming ICE candidate
  // --------------------------------------------------

  const handleRemoteIce = async (data) => {
    if (!data?.candidate) return;

    const peer = pc.current;

    if (!peer || !peer.remoteDescription) {
      pendingRemoteCandidates.current.push(data.candidate);

      console.log("ICE candidate stored for later");

      return;
    }

    try {
      await peer.addIceCandidate(new RTCIceCandidate(data.candidate));

      console.log("Remote ICE candidate added");
    } catch (error) {
      console.error("Error adding remote ICE candidate:", error);
    }
  };

  // --------------------------------------------------
  // 7. Handle errors from caller
  // --------------------------------------------------

  const handleCallerError = (data) => {
    toast.error(data.error || "Call could not be started.");

    cleanupCall();

    navigate("/chat", { replace: true });
  };

  // --------------------------------------------------
  // 8. Cleanup call
  // --------------------------------------------------

  const cleanupCall = () => {
    callEnded.current = true;

    if (localStream.current) {
      localStream.current.getTracks().forEach((track) => {
        track.stop();
      });

      localStream.current = null;
    }

    if (pc.current) {
      pc.current.ontrack = null;
      pc.current.onicecandidate = null;
      pc.current.close();
      pc.current = null;
    }

    if (remoteVideo.current) {
      remoteVideo.current.srcObject = null;
    }

    if (userVideo.current) {
      userVideo.current.srcObject = null;
    }

    pendingOffer.current = null;
    pendingRemoteCandidates.current = [];

    dispatch(setCalling(false));
  };

  // --------------------------------------------------
  // 9. Handle call end from other user
  // --------------------------------------------------

  const handleCallEnd = () => {
    cleanupCall();

    toast("Call ended");

    navigate("/chat", { replace: true });
  };

  // --------------------------------------------------
  // 10. Start camera and microphone
  // --------------------------------------------------

  const startStream = async () => {
    try {
      console.log("Requesting camera and microphone...");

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

      if (!mounted.current || callEnded.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }

      localStream.current = stream;

      if (userVideo.current) {
        userVideo.current.srcObject = stream;

        userVideo.current.play().catch((error) => {
          console.error("Local playback error:", error);
        });
      }

      stream.getAudioTracks().forEach((track) => {
        track.enabled = true;
      });

      if (!stream.getAudioTracks().length) {
        toast.error("Microphone not detected.");
      }

      // Detect cameras

      const devices = await navigator.mediaDevices.enumerateDevices();

      const videoDevices = devices.filter(
        (device) => device.kind === "videoinput",
      );

      const hasBackCamera = videoDevices.some((device) => {
        const label = device.label.toLowerCase();

        return label.includes("back") || label.includes("environment");
      });

      if (mounted.current) {
        setBackCamera(hasBackCamera);
      }

      // Create peer connection

      const peerConnection = new RTCPeerConnection({
        iceServers: [
          {
            urls: "stun:stun.l.google.com:19302",
          },
          {
            urls: "stun:stun1.l.google.com:19302",
          },
          {
            urls: "stun:stun2.l.google.com:19302",
          },
        ],
      });

      pc.current = peerConnection;

      // Add local media tracks

      stream.getTracks().forEach((track) => {
        peerConnection.addTrack(track, stream);
      });

      console.log("Peer connection initialized successfully");

      // ICE candidate generation

      peerConnection.onicecandidate = (event) => {
        if (event.candidate) {
          console.log("LOCAL ICE CANDIDATE:", {
            type: event.candidate.type,
            protocol: event.candidate.protocol,
            address: event.candidate.address,
            port: event.candidate.port,
          });

          socket.emit("ice-candidate", {
            candidate: event.candidate.toJSON(),
            id: id1,
          });
        } else {
          console.log("ICE candidate gathering completed");
        }
      };

      // Remote media

      peerConnection.ontrack = (event) => {
        console.log("REMOTE TRACK RECEIVED:", event.track.kind);

        let remoteStream = event.streams[0];

        if (!remoteStream) {
          if (!remoteVideo.current.srcObject) {
            remoteVideo.current.srcObject = new MediaStream();
          }

          remoteStream = remoteVideo.current.srcObject;

          if (
            !remoteStream
              .getTracks()
              .some((track) => track.id === event.track.id)
          ) {
            remoteStream.addTrack(event.track);
          }
        }

        if (
          remoteVideo.current &&
          remoteVideo.current.srcObject !== remoteStream
        ) {
          remoteVideo.current.srcObject = remoteStream;
        }

        if (remoteVideo.current) {
          remoteVideo.current.play().catch((error) => {
            if (error.name !== "AbortError") {
              console.error("Remote playback error:", error);
            }
          });
        }
      };

      // Connection diagnostics

      peerConnection.oniceconnectionstatechange = () => {
        console.log("ICE connection state:", peerConnection.iceConnectionState);
      };

      peerConnection.onconnectionstatechange = async () => {
        console.log("WebRTC connection state:", peerConnection.connectionState);

        if (peerConnection.connectionState === "failed") {
          console.error("WebRTC connection failed");

          const stats = await peerConnection.getStats();

          stats.forEach((report) => {
            if (report.type === "candidate-pair") {
              console.log("CANDIDATE PAIR:", report);
            }

            if (report.type === "local-candidate") {
              console.log("LOCAL CANDIDATE:", report);
            }

            if (report.type === "remote-candidate") {
              console.log("REMOTE CANDIDATE:", report);
            }
          });
        }
      };

      peerConnection.onicegatheringstatechange = () => {
        console.log("ICE gathering state:", peerConnection.iceGatheringState);
      };

      peerConnection.onicecandidateerror = (event) => {
        console.error("ICE candidate error:", {
          url: event.url,
          errorCode: event.errorCode,
          errorText: event.errorText,
        });
      };

      peerConnection.onsignalingstatechange = () => {
        console.log("Signaling state:", peerConnection.signalingState);
      };

      // Caller creates offer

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

      // Receiver processes an offer that arrived early

      if (!isCaller && pendingOffer.current) {
        const savedOffer = pendingOffer.current;

        pendingOffer.current = null;

        console.log("Processing previously received offer");

        await processOffer(savedOffer);
      }

      // Process queued ICE candidates

      await processPendingCandidates();
    } catch (error) {
      console.error("Error starting video call:", error);

      if (!mounted.current || callEnded.current) return;

      toast.error(`Failed to access camera/microphone: ${error.message}`);

      socket.emit(isCaller ? "error-caller" : "error-reciever", {
        to: id1,
        error: "Failed to access camera/microphone",
      });

      cleanupCall();

      navigate("/chat", { replace: true });
    }
  };

  // --------------------------------------------------
  // 11. Register socket listeners BEFORE starting stream
  // --------------------------------------------------

  useEffect(() => {
    if (!socket || !id1) return;

    mounted.current = true;
    callEnded.current = false;

    socket.on("offer", handleOffer);
    socket.on("answer", handleAnswer);
    socket.on("ice-candidate", handleRemoteIce);
    socket.on("end-call", handleCallEnd);
    socket.on("error-caller", handleCallerError);

    // Start stream only after listeners are registered
    startStream();

    return () => {
      mounted.current = false;

      if (localStream.current) {
        localStream.current.getTracks().forEach((track) => {
          track.stop();
        });

        localStream.current = null;
      }

      if (pc.current) {
        pc.current.close();
        pc.current = null;
      }

      if (remoteVideo.current) {
        remoteVideo.current.srcObject = null;
      }

      if (userVideo.current) {
        userVideo.current.srcObject = null;
      }

      socket.off("offer", handleOffer);
      socket.off("answer", handleAnswer);
      socket.off("ice-candidate", handleRemoteIce);
      socket.off("end-call", handleCallEnd);
      socket.off("error-caller", handleCallerError);
    };
  }, []);

  // --------------------------------------------------
  // 12. Mute microphone
  // --------------------------------------------------

  const handleMute = () => {
    if (!localStream.current) return;

    const audioTracks = localStream.current.getAudioTracks();

    if (!audioTracks.length) {
      toast.error("No audio track available.");
      return;
    }

    const enabled = mute;

    audioTracks.forEach((track) => {
      track.enabled = enabled;
    });

    setMute(!mute);
  };

  // --------------------------------------------------
  // 13. Toggle video
  // --------------------------------------------------

  const handleVideo = () => {
    if (!localStream.current) return;

    const videoTracks = localStream.current.getVideoTracks();

    if (!videoTracks.length) {
      toast.error("No video track available.");
      return;
    }

    const enabled = !video;

    videoTracks.forEach((track) => {
      track.enabled = enabled;
    });

    setVideo(enabled);
  };

  // --------------------------------------------------
  // 14. Switch camera
  // --------------------------------------------------

  const flipCamera = async () => {
    if (!backCamera || !pc.current || !localStream.current) return;

    const nextCamera = !camera;

    try {
      const newStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: {
          facingMode: nextCamera ? "environment" : "user",
        },
      });

      const newVideoTrack = newStream.getVideoTracks()[0];

      const newAudioTrack = newStream.getAudioTracks()[0];

      const videoSender = pc.current
        .getSenders()
        .find((sender) => sender.track?.kind === "video");

      const audioSender = pc.current
        .getSenders()
        .find((sender) => sender.track?.kind === "audio");

      if (videoSender && newVideoTrack) {
        await videoSender.replaceTrack(newVideoTrack);
      }

      if (audioSender && newAudioTrack) {
        await audioSender.replaceTrack(newAudioTrack);
      }

      const oldStream = localStream.current;

      localStream.current = newStream;

      if (userVideo.current) {
        userVideo.current.srcObject = newStream;

        newStream.getVideoTracks()[0].enabled = video;
        newStream.getAudioTracks()[0].enabled = !mute;
      }

      oldStream.getTracks().forEach((track) => track.stop());

      setCamera(nextCamera);
    } catch (error) {
      console.error("Camera switching error:", error);

      toast.error(`Failed to switch camera: ${error.message}`);
    }
  };

  // --------------------------------------------------
  // 15. End call
  // --------------------------------------------------

  const handleEndCall = () => {
    if (callEnded.current) return;

    socket.emit("end-call", {
      to: id1,
    });

    cleanupCall();

    navigate("/chat", { replace: true });
  };

  // --------------------------------------------------
  // 16. UI
  // --------------------------------------------------

  return (
    <div className="flex min-h-dvh flex-col bg-gray-950">
      <div className="grid flex-1 grid-cols-1 gap-3 p-3 md:grid-cols-2">
        <video
          ref={userVideo}
          muted
          autoPlay
          playsInline
          className="h-[38dvh] w-full rounded-xl bg-black object-cover md:h-[calc(100dvh-100px)]"
        />

        <video
          ref={remoteVideo}
          autoPlay
          playsInline
          className="h-[38dvh] w-full rounded-xl bg-black object-cover md:h-[calc(100dvh-100px)]"
        />
      </div>

      <div className="flex justify-center gap-4 bg-gray-900 p-4">
        <div className="flex justify-center gap-4 bg-gray-800 p-4">
          <Button
            className="rounded-full p-3 text-white"
            size="sm"
            onClick={handleEndCall}
          >
            <FcEndCall className="text-2xl" />
          </Button>

          <Button
            className="rounded-full bg-gray-600 p-3 text-white"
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
              className="rounded-full bg-gray-600 p-3 text-white"
              size="sm"
              onClick={flipCamera}
            >
              <MdOutlineFlipCameraIos className="text-2xl" />
            </Button>
          )}

          <Button
            className="rounded-full bg-gray-600 p-3 text-white"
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
