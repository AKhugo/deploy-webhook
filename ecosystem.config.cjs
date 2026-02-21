module.exports = {
  apps: [{
    name: "github-campuspharma-webhook",
    script: "./server.ts",
    interpreter: "./node_modules/.bin/tsx",

    max_memory_restart: "100",

    env: {
      NODE_ENV: "production",
      PORT: 4000,
      GITHUB_SECRET_FRONT: "[ENCRYPTION_KEY_FRONT]", // A remplacer !
      GITHUB_SECRET_API: "[ENCRYPTION_KEY_API]"      // A remplacer !
    }
  }]
}
