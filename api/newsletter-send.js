
module.exports = async function handler(req, res) {

  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "POST") {
    return res.status(405).json({
      error: "Méthode non autorisée"
    });
  }

  const supabaseUrl = process.env.SUPABASE_URL
    ?.replace(/\/rest\/v1\/?$/, "")
    .replace(/\/$/, "");

  const publicKey = process.env.SUPABASE_PUBLISHABLE_KEY;
  const adminEmail = process.env.NEWSLETTER_ADMIN_EMAIL;
  const postmarkToken = process.env.POSTMARK_SERVER_TOKEN;

  if (
    !supabaseUrl ||
    !publicKey ||
    !adminEmail ||
    !postmarkToken
  ) {
    return res.status(500).json({
      error: "Configuration manquante"
    });
  }

  const authorization = req.headers.authorization || "";

  if (!authorization.startsWith("Bearer ")) {
    return res.status(401).json({
      error: "Connexion requise"
    });
  }

  try {

    // 1. Vérification de l'administrateur

    const authResponse = await fetch(
      `${supabaseUrl}/auth/v1/user`,
      {
        headers: {
          apikey: publicKey,
          Authorization: authorization
        }
      }
    );

    const user = await authResponse.json();

    if (
      !authResponse.ok ||
      user.email?.toLowerCase() !==
        adminEmail.trim().toLowerCase()
    ) {
      return res.status(403).json({
        error: "Accès interdit"
      });
    }

    // 2. Récupération du contenu de la newsletter

    const {
      subject,
      preheader = "",
      html,
      mode
    } = req.body || {};

    if (
      typeof subject !== "string" ||
      typeof html !== "string" ||
      typeof preheader !== "string" ||
      !subject.trim() ||
      !html.trim() ||
      subject.length > 200 ||
      preheader.length > 300 ||
      html.length > 500000
    ) {
      return res.status(400).json({
        error: "Contenu invalide"
      });
    }

    // 3. Protection temporaire contre les envois de masse

    if (mode !== "test") {
      return res.status(403).json({
        error: "Les envois de masse ne sont pas encore activés"
      });
    }

    // 4. Protection du texte du préheader

    const escapeHtml = (value) =>
      value
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");

    // 5. Mise en forme de la newsletter

    const htmlBody = `
      <!DOCTYPE html>
      <html lang="fr">
      <head>
        <meta charset="UTF-8">
        <meta name="viewport"
          content="width=device-width, initial-scale=1">
      </head>

      <body style="
        margin:0;
        padding:0;
        background:#f7f4ee;
        font-family:Arial,sans-serif;
        color:#252525;
      ">

        <div style="
          display:none;
          max-height:0;
          overflow:hidden;
          opacity:0;
        ">
          ${escapeHtml(preheader)}
        </div>

        <div style="
          max-width:600px;
          margin:0 auto;
          padding:24px 16px;
        ">

          <div style="
            text-align:center;
            padding:24px 0;
            color:#b5361f;
            font-size:24px;
            font-weight:bold;
          ">
            Léïna Sensei
          </div>

          <div style="
            background:#ffffff;
            padding:28px;
            border-radius:12px;
            font-size:16px;
            line-height:1.7;
          ">
            ${html}
          </div>

          <div style="
            text-align:center;
            padding:24px 10px;
            font-size:12px;
            color:#777777;
            line-height:1.6;
          ">

            La minute japonaise — Léïna Sensei

            <br><br>

            <a href="{{{ pm:unsubscribe }}}"
               style="color:#777777;">
              Se désinscrire de la newsletter
            </a>

          </div>

        </div>

      </body>
      </html>
    `;

    // 6. Envoi de l'email test avec Postmark

    const response = await fetch(
      "https://api.postmarkapp.com/email",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          "X-Postmark-Server-Token": postmarkToken
        },
        body: JSON.stringify({
          From: "leina@leina-sensei.fr",
          To: adminEmail.trim().toLowerCase(),
          Subject: `[TEST] ${subject.trim()}`,
          HtmlBody: htmlBody,
          MessageStream: "broadcast",
          Tag: "la-minute-japonaise-test",
          TrackOpens: false
        })
      }
    );

    const result = await response.json();

    if (!response.ok || result.ErrorCode !== 0) {

      console.error(
        "Erreur Postmark newsletter",
        response.status,
        result.ErrorCode
      );

      return res.status(502).json({
        error: "Postmark n'a pas accepté l'envoi",
        details: result.Message || ""
      });
    }

    return res.status(200).json({
      success: true,
      message: "Email test envoyé",
      messageId: result.MessageID
    });

  } catch (error) {

    console.error("Erreur envoi newsletter", error.message);

    return res.status(500).json({
      error: "Impossible d'envoyer la newsletter"
    });

  }
};
