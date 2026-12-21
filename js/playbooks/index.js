import lash from './lash.js';
import mina from './mina.js';
export const PLAYBOOKS = [lash, mina];
export const playbook = id => PLAYBOOKS.find(p => p.id === Number(id)) || null;
