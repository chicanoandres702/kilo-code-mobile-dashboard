#!/usr/bin/env node
const readline = require('readline');
const fetch = require('node-fetch');

const BASE_URL = 'http://127.0.0.1:8085';

const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    prompt: '\x1b[36mKilo-Agent >\x1b[0m '
});

console.log('\x1b[35mSYS CORE // Initializing Agentic Workspace Interface...\x1b[0m');
rl.prompt();

rl.on('line', async (line) => {
    const input = line.trim().toLowerCase();
    
    if (input === 'exit' || input === 'quit') process.exit(0);
    
    try {
        if (input.startsWith('open ')) {
            const repo = input.split(' ')[1];
            console.log(`\x1b[34m[SYS] Connecting to workspace: ${repo}...\x1b[0m`);
            const res = await fetch(`${BASE_URL}/api/start-kilo`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ repoName: repo })
            });
            const data = await res.json();
            console.log(`\x1b[32m[SYS] ${data.message}\x1b[0m`);
        } 
        else if (input.startsWith('sync ')) {
            const url = input.split(' ')[1];
            console.log(`\x1b[34m[SYS] Pulling manifest from matrix...\x1b[0m`);
            const res = await fetch(`${BASE_URL}/api/clone-repo`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ url })
            });
            const data = await res.json();
            console.log(`\x1b[32m[SYS] ${data.message}\x1b[0m`);
        }
        else if (input === 'status') {
            const res = await fetch(`${BASE_URL}/api/sessions`);
            const sessions = await res.json();
            console.log('\x1b[34m--- ACTIVE MEMORY BANKS ---\x1b[0m');
            sessions.forEach(s => console.log(`\x1b[32m[LIVE]\x1b[0m ${s.replace('kilo_','')}`));
        }
        else if (input === 'help') {
            console.log('Available Commands:\n - open <repo-name>\n - sync <git-url>\n - status\n - exit');
        }
        else {
            console.log('\x1b[33m[SYS] Agent unrecognized command. Use "help".\x1b[0m');
        }
    } catch (err) {
        console.log('\x1b[31m[SYS] Matrix linkage error. Daemon offline.\x1b[0m');
    }
    rl.prompt();
}).on('close', () => process.exit(0));
