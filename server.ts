import express, { type Request, type Response } from 'express';
import { execFile } from 'child_process';
import crypto from 'crypto';

// --- Configuration ---

const GITHUB_SECRET = process.env.GITHUB_SECRET;
if (!GITHUB_SECRET) {
    console.error('GITHUB_SECRET is not set. Exiting.');
    process.exit(1);
}

const DEPLOY_TIMEOUT = 5 * 60 * 1000; // 5 minutes

// Mapping branche -> script de deploiement
const DEPLOY_SCRIPTS: Record<string, string> = {
    test: '/home/campuspharma.org/test.campuspharma.org/deploy-front-staging.sh',
    master: '/home/campuspharma.org/public_html/deploy-front-prod.sh',
};

// --- Lock de deploiement (par branche) ---

const deployLocks = new Map<string, boolean>();

function isDeploying(branch: string): boolean {
    return deployLocks.get(branch) === true;
}

function setDeploying(branch: string, value: boolean): void {
    deployLocks.set(branch, value);
}

// --- Signature GitHub ---

declare global {
    namespace Express {
        interface Request {
            rawBody?: Buffer;
        }
    }
}

function verifyGitHubSignature(req: Request): boolean {
    const signature = req.headers['x-hub-signature-256'];
    if (!signature || !req.rawBody) return false;

    const hmac = crypto.createHmac('sha256', GITHUB_SECRET ?? '');
    const digest = 'sha256=' + hmac.update(req.rawBody).digest('hex');

    const sig = Array.isArray(signature) ? signature[0] : signature;
    if (!sig) return false;

    const sigBuffer = Buffer.from(sig);
    const digestBuffer = Buffer.from(digest);

    if (sigBuffer.length !== digestBuffer.length) return false;
    return crypto.timingSafeEqual(sigBuffer, digestBuffer);
}

// --- Deploiement ---

function deploy(branch: string): void {
    const script = DEPLOY_SCRIPTS[branch];
    if (!script) {
        console.error(`[${new Date().toISOString()}] Pas de script configure pour la branche "${branch}".`);
        return;
    }

    if (isDeploying(branch)) {
        console.log(`[${new Date().toISOString()}] Deploiement deja en cours sur "${branch}". Ignore.`);
        return;
    }

    setDeploying(branch, true);
    console.log(`[${new Date().toISOString()}] Lancement du deploiement sur "${branch}"...`);

    const args = branch === 'test' ? ['true'] : [];

    execFile(script, args, { timeout: DEPLOY_TIMEOUT }, (error, stdout, stderr) => {
        setDeploying(branch, false);

        if (error) {
            console.error(`[${new Date().toISOString()}] Erreur deploiement "${branch}": ${error.message}`);
        }
        if (stderr) {
            console.error(`[${new Date().toISOString()}] stderr "${branch}": ${stderr}`);
        }
        if (stdout) {
            console.log(`[${new Date().toISOString()}] stdout "${branch}": ${stdout}`);
        }
    });
}

// --- Serveur Express ---

const app = express();

app.use(express.json({
    limit: '1mb',
    verify: (req: Request, _res: Response, buf: Buffer) => {
        req.rawBody = buf;
    }
}));

app.get('/', (req: Request, res: Response) => {
    res.status(200).send('Webhook listener actif');
});

app.post('/pipeline/webhooks', (req: Request, res: Response) => {
    if (!verifyGitHubSignature(req)) {
        console.error(`[${new Date().toISOString()}] Signature invalide.`);
        res.status(401).send('Acces refuse');
        return;
    }

    const event = req.headers['x-github-event'];

    // Push direct sur test -> deployer
    if (event === 'push') {
        const ref: string = req.body.ref ?? '';
        const branch = ref.replace('refs/heads/', '');

        if (branch === 'test') {
            console.log(`[${new Date().toISOString()}] Push sur "test". Deploiement...`);
            res.status(200).send('Deploiement en cours...');
            deploy('test');
            return;
        }
    }

    // PR mergee sur test ou master -> deployer
    if (event === 'pull_request') {
        const action: string = req.body.action;
        const merged: boolean = req.body.pull_request?.merged === true;
        const targetBranch: string = req.body.pull_request?.base?.ref ?? '';

        if (action === 'closed' && merged && DEPLOY_SCRIPTS[targetBranch]) {
            console.log(`[${new Date().toISOString()}] PR mergee sur "${targetBranch}". Deploiement...`);
            res.status(200).send('Deploiement en cours...');
            deploy(targetBranch);
            return;
        }
    }

    res.status(200).send('Evenement ignore.');
});

const PORT = process.env.PORT || 4000;
app.listen(PORT, () => {
    console.log(`Webhook listener actif sur le port ${PORT}`);
});
