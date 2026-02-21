module.exports = {
  apps : [{
    name: "github-webhook",
    script: "./server.js",
    env: {
      NODE_ENV: "production",
      PORT: 4000,
      GITHUB_SECRET: "TON_MOT_DE_PASSE_GENERE_ICI" // 🔒 À remplacer !
    }
  }]
}