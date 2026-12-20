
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

const ICE_SERVERS = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
  { urls: "stun:stun2.l.google.com:19302" },
  { urls: "stun:stun3.l.google.com:19302" },
  { urls: "stun:stun4.l.google.com:19302" },
];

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
  const startPromise = useRef(null);
  const candidateQueue = useRef(Promise.resolve());

  const location = useLocation();
  const { id1, isCaller } = location.state || {};

  const user = useSelector((state) => state.user);
  const navigate = useNavigate();
  const dispatch = useDispatch();

  // --------------------------------------------------
  // 1. Process queued ICE candidates sequentially
  // --------------------------------------------------

  const processPendingCandidates = async () => {
    const peer = pc.current;

    if (!peer?.remoteDescription) return;

    while (
      pendingRemoteCandidates.current.length > 0 &&
      peer === pc.current
    ) {
      const candidate = pendingRemoteCandidates.current.shift();

      try {
        await peer.addIceCandidate(new RTCIceCandidate(candidate));
        console.log("Pending ICE candidate added");
      } catch (error) {
        console.error("Pending ICE candidate error:", error);
      }
    }
  };

  // --------------------------------------------------
  // 2. Process incoming offer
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
          "Cannot process offer. Signaling state:",
          peer.signalingState
        );
        return;
      }

      await peer.setRemoteDescription(
        new RTCSessionDescription(offerData.offer)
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
  // 3. Handle incoming offer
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
  // 4. Handle incoming answer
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
          peer.signalingState
        );
        return;
      }

      await peer.setRemoteDescription(
        new RTCSessionDescription(data.answer)
      );

      await processPendingCandidates();

      console.log("Remote answer successfully applied");
    } catch (error) {
      console.error("Error handling answer:", error);
    }
  };

  // --------------------------------------------------
  // 5. Handle incoming ICE candidates
  // --------------------------------------------------

  const handleRemoteIce = (data) => {
    if (!data?.candidate) return;

    const peer = pc.current;

    if (!peer || !peer.remoteDescription) {
      pendingRemoteCandidates.current.push(data.candidate);
      console.log("ICE candidate stored for later");
      return;
    }

    candidateQueue.current = candidateQueue.current
      .then(async () => {
        if (peer !== pc.current) return;

        await peer.addIceCandidate(
          new RTCIceCandidate(data.candidate)
        );

        console.log("Remote ICE candidate added");
      })
      .catch((error) => {
        console.error("Error adding remote ICE candidate:", error);
      });
  };

  // --------------------------------------------------
  // 6. Cleanup call
  // --------------------------------------------------

  const cleanupCall = () => {
    if (callEnded.current) return;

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
      pc.current.onconnectionstatechange = null;
      pc.current.oniceconnectionstatechange = null;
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
  // 7. Handle call errors and remote call ending
  // --------------------------------------------------

  const handleCallerError = (data) => {
    toast.error(data?.error || "Call could not be started.");
    cleanupCall();
    navigate("/chat", { replace: true });
  };

  const handleCallEnd = () => {
    cleanupCall();
    toast("Call ended");
    navigate("/chat", { replace: true });
  };

  // --------------------------------------------------
  // 8. Start camera, microphone and peer connection
  // --------------------------------------------------

  const startStream = async () => {
    if (startPromise.current) return startPromise.current;

    startPromise.current = (async () => {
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

        // Detect available cameras
        const devices = await navigator.mediaDevices.enumerateDevices();

        const videoDevices = devices.filter(
          (device) => device.kind === "videoinput"
        );

        const hasMultipleCameras = videoDevices.length > 1;

        if (mounted.current) {
          setBackCamera(hasMultipleCameras);
        }

        // Create peer connection using free Google STUN servers
        const peerConnection = new RTCPeerConnection({
          iceServers: ICE_SERVERS,
          iceCandidatePoolSize: 10,
        });

        pc.current = peerConnection;

        // Add local media
        stream.getTracks().forEach((track) => {
          peerConnection.addTrack(track, stream);
        });

        console.log("Peer connection initialized successfully");

        // Local ICE candidates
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

        // Remote audio and video
        peerConnection.ontrack = async (event) => {
          console.log("REMOTE TRACK RECEIVED:", event.track.kind);

          if (!remoteVideo.current) return;

          let remoteStream = event.streams?.[0];

          if (!remoteStream) {
            remoteStream = remoteVideo.current.srcObject;

            if (!remoteStream) {
              remoteStream = new MediaStream();
              remoteVideo.current.srcObject = remoteStream;
            }

            if (
              !remoteStream
                .getTracks()
                .some((track) => track.id === event.track.id)
            ) {
              remoteStream.addTrack(event.track);
            }
          }

          if (remoteVideo.current.srcObject !== remoteStream) {
            remoteVideo.current.srcObject = remoteStream;
          }

          try {
            await remoteVideo.current.play();
          } catch (error) {
            if (error.name !== "AbortError") {
              console.error("Remote playback error:", error);
            }
          }
        };

        // ICE connection state
        peerConnection.oniceconnectionstatechange = () => {
          console.log(
            "ICE connection state:",
            peerConnection.iceConnectionState
          );
        };

        // Overall connection state
        peerConnection.onconnectionstatechange = async () => {
          console.log(
            "WebRTC connection state:",
            peerConnection.connectionState
          );

          if (
            peerConnection.connectionState === "failed" &&
            peerConnection === pc.current
          ) {
            console.error("WebRTC connection failed");

            const stats = await peerConnection.getStats();

            stats.forEach((report) => {
              if (
                report.type === "candidate-pair" &&
                (report.selected || report.nominated)
              ) {
                console.log("SELECTED CANDIDATE PAIR:", report);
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
          console.log(
            "ICE gathering state:",
            peerConnection.iceGatheringState
          );
        };

        peerConnection.onicecandidateerror = (event) => {
          console.error("ICE candidate error:", {
            url: event.url,
            errorCode: event.errorCode,
            errorText: event.errorText,
          });
        };

        peerConnection.onsignalingstatechange = () => {
          console.log(
            "Signaling state:",
            peerConnection.signalingState
          );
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

        // Receiver handles early offer
        if (!isCaller && pendingOffer.current) {
          const savedOffer = pendingOffer.current;
          pendingOffer.current = null;

          console.log("Processing previously received offer");

          await processOffer(savedOffer);
        }

        await processPendingCandidates();
      } catch (error) {
        console.error("Error starting video call:", error);

        if (!mounted.current || callEnded.current) return;

        toast.error(
          `Failed to access camera/microphone: ${error.message}`
        );

        socket.emit(isCaller ? "error-caller" : "error-reciever", {
          to: id1,
          error: "Failed to access camera/microphone",
        });

        cleanupCall();
        navigate("/chat", { replace: true });
      }
    })();

    return startPromise.current;
  };

  // --------------------------------------------------
  // 9. Register socket listeners before starting stream
  // --------------------------------------------------

  useEffect(() => {
    if (!socket || !id1) {
      navigate("/chat", { replace: true });
      return;
    }

    mounted.current = true;
    callEnded.current = false;

    socket.on("offer", handleOffer);
    socket.on("answer", handleAnswer);
    socket.on("ice-candidate", handleRemoteIce);
    socket.on("end-call", handleCallEnd);
    socket.on("error-caller", handleCallerError);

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

      socket.off("offer", handleOffer);
      socket.off("answer", handleAnswer);
      socket.off("ice-candidate", handleRemoteIce);
      socket.off("end-call", handleCallEnd);
      socket.off("error-caller", handleCallerError);
    };
  }, []);

  // --------------------------------------------------
  // 10. Mute microphone
  // --------------------------------------------------

  const handleMute = () => {
    if (!localStream.current) return;

    const audioTracks = localStream.current.getAudioTracks();

    if (!audioTracks.length) {
      toast.error("No audio track available.");
      return;
    }

    const nextMute = !mute;

    audioTracks.forEach((track) => {
      track.enabled = !nextMute;
    });

    setMute(nextMute);
  };

  // --------------------------------------------------
  // 11. Toggle video
  // --------------------------------------------------

  const handleVideo = () => {
    if (!localStream.current) return;

    const videoTracks = localStream.current.getVideoTracks();

    if (!videoTracks.length) {
      toast.error("No video track available.");
      return;
    }

    const nextVideo = !video;

    videoTracks.forEach((track) => {
      track.enabled = nextVideo;
    });

    setVideo(nextVideo);
  };

  // --------------------------------------------------
  // 12. Switch camera
  // --------------------------------------------------

  const flipCamera = async () => {
    if (!localStream.current || !pc.current) return;

    const oldStream = localStream.current;
    const oldVideoTrack = oldStream.getVideoTracks()[0];

    if (!oldVideoTrack) return;

    const nextCamera = !camera;
    let newStream = null;

    try {
      // Keep the existing microphone active.
      oldVideoTrack.stop();
      oldStream.removeTrack(oldVideoTrack);

      try {
        newStream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: {
            facingMode: {
              exact: nextCamera ? "environment" : "user",
            },
            width: { ideal: 640 },
            height: { ideal: 480 },
          },
        });
      } catch (firstError) {
        console.warn(
          "Exact camera selection failed; trying ideal facing mode:",
          firstError
        );

        newStream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: {
            facingMode: {
              ideal: nextCamera ? "environment" : "user",
            },
          },
        });
      }

      const newVideoTrack = newStream.getVideoTracks()[0];

      if (!newVideoTrack) {
        throw new Error("New camera track was not available.");
      }

      newVideoTrack.enabled = video;

      const videoSender = pc.current
        .getSenders()
        .find((sender) => sender.track?.kind === "video");

      if (!videoSender) {
        throw new Error("Video sender was not found.");
      }

      await videoSender.replaceTrack(newVideoTrack);

      oldStream.addTrack(newVideoTrack);
      localStream.current = oldStream;

      if (userVideo.current) {
        userVideo.current.srcObject = oldStream;

        userVideo.current.play().catch((error) => {
          console.error("Local camera playback error:", error);
        });
      }

      setCamera(nextCamera);

      console.log("Camera switched successfully");
    } catch (error) {
      console.error("Camera switching error:", error);

      if (newStream) {
        newStream.getTracks().forEach((track) => track.stop());
      }

      toast.error(`Failed to switch camera: ${error.message}`);
    }
  };

  // --------------------------------------------------
  // 13. End call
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
  // 14. UI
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
