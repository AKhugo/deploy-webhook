import * as crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import express, { type Request, type Response } from 'express';

// --- Configuration ---

// Secrets par repo (GITHUB_SECRET_FRONT fallback sur GITHUB_SECRET pour retrocompatibilite)
const GITHUB_SECRET_FRONT = process.env.GITHUB_SECRET_FRONT || process.env.GITHUB_SECRET;
const GITHUB_SECRET_API = process.env.GITHUB_SECRET_API;

if (!GITHUB_SECRET_FRONT) {
    console.error('GITHUB_SECRET_FRONT (ou GITHUB_SECRET) non defini. Arret.');
    process.exit(1);
}
if (!GITHUB_SECRET_API) {
    console.error('GITHUB_SECRET_API non defini. Arret.');
    process.exit(1);
}

const DEPLOY_TIMEOUT = 5 * 60 * 1000; // 5 minutes

// --- Configuration des repos ---

interface BranchConfig {
    script: string;
    args: string[];
}

interface RepoConfig {
    secret: string;
    branches: Record<string, BranchConfig>;
    pushBranches: string[]; // branches qui declenchent un deploy sur push direct
}

const REPOS: Record<string, RepoConfig> = {
    front: {
        secret: GITHUB_SECRET_FRONT,
        branches: {
            test: {
                script: '/home/campuspharma.org/test.campuspharma.org/deploy-front-staging.sh',
                args: ['true'],
            },
            master: {
                script: '/home/campuspharma.org/public_html/deploy-front-prod.sh',
                args: [],
            },
        },
        pushBranches: ['test'],
    },
    api: {
        secret: GITHUB_SECRET_API,
        branches: {
            test: {
                script: '/home/campuspharma/api-test.campuspharma.org/deploy-test.sh',
                args: ['true'],
            },
            main: {
                script: '/home/campuspharma/api-v2.campuspharma.org/deploy-prod.sh',
                args: [],
            },
        },
        pushBranches: ['test'],
    },
};

// --- Lock de deploiement (par repo:branche) ---

const deployLocks = new Map<string, boolean>();

function isDeploying(lockKey: string): boolean {
    return deployLocks.get(lockKey) === true;
}

function setDeploying(lockKey: string, value: boolean): void {
    deployLocks.set(lockKey, value);
}

// --- Signature GitHub ---

declare global {
    namespace Express {
        interface Request {
            rawBody?: Buffer;
        }
    }
}

function verifyGitHubSignature(req: Request, secret: string): boolean {
    const signature = req.headers['x-hub-signature-256'];
    if (!signature || !req.rawBody) return false;

    const hmac = crypto.createHmac('sha256', secret);
    const digest = 'sha256=' + hmac.update(req.rawBody).digest('hex');

    const sig = Array.isArray(signature) ? signature[0] : signature;
    if (!sig) return false;

    const sigBuffer = Buffer.from(sig);
    const digestBuffer = Buffer.from(digest);

    if (sigBuffer.length !== digestBuffer.length) return false;
    return crypto.timingSafeEqual(sigBuffer, digestBuffer);
}

// --- Deploiement ---

function deploy(repoName: string, branch: string): void {
    const repo = REPOS[repoName];
    if (!repo) {
        console.error(`[${new Date().toISOString()}] Repo "${repoName}" non configure.`);
        return;
    }

    const branchConfig = repo.branches[branch];
    if (!branchConfig) {
        console.error(`[${new Date().toISOString()}] Pas de script configure pour "${repoName}:${branch}".`);
        return;
    }

    const lockKey = `${repoName}:${branch}`;

    if (isDeploying(lockKey)) {
        console.log(`[${new Date().toISOString()}] Deploiement deja en cours sur "${repoName}:${branch}". Ignore.`);
        return;
    }

    setDeploying(lockKey, true);
    console.log(`[${new Date().toISOString()}] Lancement du deploiement "${repoName}:${branch}"...`);

    execFile(branchConfig.script, branchConfig.args, { timeout: DEPLOY_TIMEOUT }, (error, stdout, stderr) => {
        setDeploying(lockKey, false);

        if (error) {
            console.error(`[${new Date().toISOString()}] Erreur deploiement "${repoName}:${branch}": ${error.message}`);
        }
        if (stderr) {
            console.error(`[${new Date().toISOString()}] stderr "${repoName}:${branch}": ${stderr}`);
        }
        if (stdout) {
            console.log(`[${new Date().toISOString()}] stdout "${repoName}:${branch}": ${stdout}`);
        }
    });
}

// --- Handler webhook generique ---

function handleWebhook(req: Request, res: Response, repoName: string): void {
    const repo = REPOS[repoName];
    if (!repo) {
        console.error(`[${new Date().toISOString()}] Repo "${repoName}" non configure.`);
        res.status(500).send('Configuration invalide.');
        return;
    }

    console.log(`[${new Date().toISOString()}] Requete entrante sur "${repoName}".`);

    if (!verifyGitHubSignature(req, repo.secret)) {
        console.error(`[${new Date().toISOString()}] Signature invalide pour "${repoName}".`);
        res.status(401).send('Acces refuse');
        return;
    }

    const event = req.headers['x-github-event'];

    // Push direct sur une branche autorisee -> deployer
    if (event === 'push') {
        const ref: string = req.body.ref ?? '';
        const branch = ref.replace('refs/heads/', '');

        if (repo.pushBranches.includes(branch)) {
            console.log(`[${new Date().toISOString()}] Push sur "${repoName}:${branch}". Deploiement...`);
            res.status(200).send('Deploiement en cours...');
            deploy(repoName, branch);
            return;
        }
    }

    // PR mergee sur une branche configuree -> deployer
    if (event === 'pull_request') {
        const action: string = req.body.action;
        const merged: boolean = req.body.pull_request?.merged === true;
        const targetBranch: string = req.body.pull_request?.base?.ref ?? '';

        if (action === 'closed' && merged && repo.branches[targetBranch]) {
            console.log(`[${new Date().toISOString()}] PR mergee sur "${repoName}:${targetBranch}". Deploiement...`);
            res.status(200).send('Deploiement en cours...');
            deploy(repoName, targetBranch);
            return;
        }
    }

    res.status(200).send('Evenement ignore.');
}

// --- Serveur Express ---

const app = express();

app.use(express.json({
    limit: '1mb',
    verify: (req: Request, _res: Response, buf: Buffer) => {
        req.rawBody = buf;
    }
}));

// Health check
app.get('/', (_req: Request, res: Response) => {
    res.status(200).send('Webhook listener actif');
});

// Front — ancien endpoint conserve pour retrocompatibilite
app.post('/pipeline/webhooks', (req: Request, res: Response) => {
    handleWebhook(req, res, 'front');
});

// API — nouvel endpoint
app.post('/pipeline/webhooks/api', (req: Request, res: Response) => {
    handleWebhook(req, res, 'api');
});

const PORT = process.env.PORT || 4000;
app.listen(PORT, () => {
    console.log(`Webhook listener actif sur le port ${PORT}`);
});
