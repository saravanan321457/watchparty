const WebSocket = require('ws');
const http = require('http');

const PORT = process.env.PORT || 8091;
const server = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok' }));
    return;
  }
  res.writeHead(404);
  res.end();
});

const wss = new WebSocket.Server({ server });
const rooms = new Map();

function send(socket, message) {
  if (socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
}

function broadcast(room, message, exceptSocket) {
  for (const viewer of room.viewers) {
    if (viewer !== exceptSocket) send(viewer, message);
  }
  if (room.host !== exceptSocket) send(room.host, message);
}

function leaveRoom(socket, roomId, role) {
  const room = rooms.get(roomId);
  if (!room) return;
  if (role === 'host' && room.host === socket) {
    broadcast(room, { type: 'host_left' }, socket);
    rooms.delete(roomId);
  } else if (role === 'viewer' && room.viewers.delete(socket)) {
    send(room.host, { type: 'viewer_left', viewerCount: room.viewers.size });
  }
}

wss.on('connection', (ws) => {
  let currentRoomId = null;
  let role = null;

  ws.on('message', (rawMessage) => {
    let data;
    try {
      data = JSON.parse(rawMessage.toString());
    } catch (_) {
      send(ws, { type: 'error', message: 'Invalid message format' });
      return;
    }

    if (data.type === 'create_room') {
      const roomId = String(data.roomId || '').trim();
      if (!roomId) return send(ws, { type: 'error', message: 'Room ID is required' });
      if (rooms.has(roomId)) return send(ws, { type: 'error', message: 'Room already exists' });

      // Local files use direct WebRTC (host + one viewer). YouTube/web rooms
      // use broadcast mode, which supports any number of viewers.
      const mode = data.mode === 'direct' ? 'direct' : 'broadcast';
      rooms.set(roomId, { host: ws, viewers: new Set(), mode });
      currentRoomId = roomId;
      role = 'host';
      send(ws, { type: 'room_created', roomId, mode });
      return;
    }

    if (data.type === 'join_room') {
      const roomId = String(data.roomId || '').trim();
      const room = rooms.get(roomId);
      if (!room) return send(ws, { type: 'error', message: 'Room not found' });
      if (room.mode === 'direct' && room.viewers.size >= 1) {
        return send(ws, { type: 'error', message: 'This private room already has a viewer' });
      }

      room.viewers.add(ws);
      currentRoomId = roomId;
      role = 'viewer';
      send(ws, { type: 'room_joined', roomId, mode: room.mode, viewerCount: room.viewers.size });
      send(room.host, { type: 'viewer_joined', viewerCount: room.viewers.size });
      return;
    }

    const room = currentRoomId ? rooms.get(currentRoomId) : null;
    if (!room || !role) return send(ws, { type: 'error', message: 'Join a room first' });

    if (room.mode === 'direct') {
      const viewer = room.viewers.values().next().value;
      send(role === 'host' ? viewer : room.host, data);
    } else {
      // Do not echo a sender's play/sync/chat event back to itself.
      broadcast(room, data, ws);
    }
  });

  ws.on('close', () => {
    if (currentRoomId && role) leaveRoom(ws, currentRoomId, role);
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Server listening on http://0.0.0.0:${PORT}`);
});
