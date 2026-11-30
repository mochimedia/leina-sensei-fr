
const { createHash } = require("node:crypto");

module.exports = async function handler(req, res) {

  res.setHeader("Cache-Control", "no-store");

  if (!["GET", "POST"].includes(req.method)) {
    return res.status(405).json({
      error: "Méthode non autorisée"
    });
  }

  const supabaseUrl = process.env.SUPABASE_URL
    ?.replace(/\/rest\/v1\/?$/, "")
    .replace(/\/$/, "");

  const publicKey = process.env.SUPABASE_PUBLISHABLE_KEY;
  const secretKey = process.env.SUPABASE_SECRET_KEY;
  const adminEmail = process.env.NEWSLETTER_ADMIN_EMAIL;

  if (
    !supabaseUrl ||
    !publicKey ||
    !secretKey ||
    !adminEmail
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

  const dbHeaders = {
    apikey: secretKey,
    "Content-Type": "application/json",
    Prefer: "return=representation"
  };

  if (!secretKey.startsWith("sb_secret_")) {
    dbHeaders.Authorization = `Bearer ${secretKey}`;
  }

  const tableUrl =
    `${supabaseUrl}/rest/v1/newsletter_campaigns`;

  try {

    // 1. VERIFICATION DE L'ADMINISTRATEUR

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
      user.email?.trim().toLowerCase() !==
        adminEmail.trim().toLowerCase()
    ) {
      return res.status(403).json({
        error: "Accès interdit"
      });
    }

    // 2. RECUPERER LES NEWSLETTERS PROGRAMMEES

    if (req.method === "GET") {

      const campaigns = [];
      let offset = 0;

      while (true) {

        const response = await fetch(
          `${tableUrl}?status=eq.scheduled&select=*&order=scheduled_at.asc,id.asc&limit=100&offset=${offset}`,
          { headers: dbHeaders }
        );

        if (!response.ok) {
          throw new Error(
            "Impossible de récupérer les newsletters"
          );
        }

        const page = await response.json();

        if (!page.length) break;

        campaigns.push(...page);
        offset += page.length;

      }

      return res.status(200).json({
        success: true,
        campaigns
      });

    }

    const {
      action = "schedule",
      id,
      subject,
      preheader = "",
      html,
      scheduled_at
    } = req.body || {};

    // 3. ANNULER UNE NEWSLETTER PROGRAMMEE

    if (action === "cancel") {

      if (!Number.isSafeInteger(id) || id <= 0) {
        return res.status(400).json({
          error: "Identifiant invalide"
        });
      }

      const response = await fetch(
        `${tableUrl}?id=eq.${id}&status=eq.scheduled`,
        {
          method: "PATCH",
          headers: dbHeaders,
          body: JSON.stringify({
            status: "cancelled",
            send_key: null
          })
        }
      );

      if (!response.ok) {
        throw new Error("Annulation impossible");
      }

      const rows = await response.json();

      if (!rows.length) {
        return res.status(409).json({
          error: "Cette newsletter ne peut plus être annulée"
        });
      }

      return res.status(200).json({
        success: true,
        message: "Newsletter annulée"
      });

    }

    // 4. VERIFIER LE CONTENU

    if (!["schedule", "update"].includes(action)) {
      return res.status(400).json({
        error: "Action invalide"
      });
    }

    if (
      typeof subject !== "string" ||
      typeof preheader !== "string" ||
      typeof html !== "string" ||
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

    // 5. VERIFIER LA DATE D'ENVOI

    if (
      typeof scheduled_at !== "string" ||
      !/(Z|[+-]\d{2}:\d{2})$/.test(scheduled_at)
    ) {
      return res.status(400).json({
        error: "Date ou fuseau horaire invalide"
      });
    }

    const scheduledDate = new Date(scheduled_at);

    if (
      Number.isNaN(scheduledDate.getTime()) ||
      scheduledDate.getTime() <= Date.now()
    ) {
      return res.status(400).json({
        error: "Choisis une date dans le futur"
      });
    }

    // 6. PROTECTION CONTRE LES DOUBLONS

    const sendKey = createHash("sha256")
      .update(JSON.stringify({
        subject: subject.trim(),
        preheader,
        html
      }))
      .digest("hex");

    const values = {
      subject: subject.trim(),
      preheader,
      html_body: html,
      scheduled_at: scheduledDate.toISOString(),
      status: "scheduled",
      send_key: sendKey,
      recipients_count: 0,
      sent_count: 0,
      failed_count: 0,
      last_error: null
    };

    // 7. MODIFIER UNE NEWSLETTER PROGRAMMEE

    if (action === "update") {

      if (!Number.isSafeInteger(id) || id <= 0) {
        return res.status(400).json({
          error: "Identifiant invalide"
        });
      }

      const response = await fetch(
        `${tableUrl}?id=eq.${id}&status=eq.scheduled`,
        {
          method: "PATCH",
          headers: dbHeaders,
          body: JSON.stringify(values)
        }
      );

      if (response.status === 409) {
        return res.status(409).json({
          error: "Cette newsletter existe déjà"
        });
      }

      if (!response.ok) {
        throw new Error("Modification impossible");
      }

      const rows = await response.json();

      if (!rows.length) {
        return res.status(409).json({
          error: "Cette newsletter ne peut plus être modifiée"
        });
      }

      return res.status(200).json({
        success: true,
        message: "Newsletter modifiée",
        campaign: rows[0]
      });

    }

    // 8. PROGRAMMER UNE NOUVELLE NEWSLETTER

    const response = await fetch(
      tableUrl,
      {
        method: "POST",
        headers: dbHeaders,
        body: JSON.stringify(values)
      }
    );

    if (response.status === 409) {
      return res.status(409).json({
        error: "Cette newsletter existe déjà"
      });
    }

    if (!response.ok) {
      throw new Error(
        "Impossible de programmer la newsletter"
      );
    }

    const rows = await response.json();

    return res.status(200).json({
      success: true,
      message: "Newsletter programmée",
      campaign: rows[0]
    });

  } catch (error) {

    console.error(
      "Erreur programmation newsletter",
      error.message
    );

    return res.status(500).json({
      error: "Erreur lors de la programmation"
    });

  }

};
