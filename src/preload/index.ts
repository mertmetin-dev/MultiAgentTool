import { contextBridge, ipcRenderer } from 'electron'
import type { BoardApi, BoardEvent } from '../shared/types'

const api: BoardApi = {
  platform: process.platform,
  load: () => ipcRenderer.invoke('load'),
  getSessions: (cardId) => ipcRenderer.invoke('getSessions', cardId),
  addList: (name) => ipcRenderer.invoke('addList', name),
  renameList: (listId, name) => ipcRenderer.invoke('renameList', listId, name),
  moveList: (listId, index) => ipcRenderer.invoke('moveList', listId, index),
  removeList: (listId) => ipcRenderer.invoke('removeList', listId),
  create: (listId, title) => ipcRenderer.invoke('create', listId, title),
  update: (cardId, input) => ipcRenderer.invoke('update', cardId, input),
  remove: (cardId) => ipcRenderer.invoke('remove', cardId),
  move: (cardId, listId, index) => ipcRenderer.invoke('move', cardId, listId, index),
  setDone: (cardId, isDone) => ipcRenderer.invoke('setDone', cardId, isDone),
  setArchived: (cardId, isArchived) => ipcRenderer.invoke('setArchived', cardId, isArchived),
  archiveDone: (listId) => ipcRenderer.invoke('archiveDone', listId),
  start: (cardId, agentId, note) => ipcRenderer.invoke('start', cardId, agentId, note),
  orchestrate: (cardId, note) => ipcRenderer.invoke('orchestrate', cardId, note),
  startNew: (input) => ipcRenderer.invoke('startNew', input),
  reply: (cardId, text) => ipcRenderer.invoke('reply', cardId, text),
  stop: (cardId) => ipcRenderer.invoke('stop', cardId),
  decide: (decisionId, isApproved) => ipcRenderer.invoke('decide', decisionId, isApproved),
  pickFolder: () => ipcRenderer.invoke('pickFolder'),
  setPermission: (name, isOpen) => ipcRenderer.invoke('setPermission', name, isOpen),
  setTool: (server, tool, isOpen) => ipcRenderer.invoke('setTool', server, tool, isOpen),
  setOrchestrator: (listId, agentId) => ipcRenderer.invoke('setOrchestrator', listId, agentId),
  setMaxAgents: (count) => ipcRenderer.invoke('setMaxAgents', count),
  onEvent: (listener) => {
    const forward = (_: unknown, event: BoardEvent) => listener(event)
    ipcRenderer.on('event', forward)
    return () => ipcRenderer.off('event', forward)
  }
}

contextBridge.exposeInMainWorld('board', api)
