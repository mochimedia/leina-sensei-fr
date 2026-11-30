
const { timingSafeEqual } = require("node:crypto");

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

  const secretKey = process.env.SUPABASE_SECRET_KEY;
  const webhookSecret = process.env.NEWSLETTER_WEBHOOK_SECRET;

  if (!supabaseUrl || !secretKey || !webhookSecret) {
    return res.status(500).json({
      error: "Configuration manquante"
    });
  }

  // 1. Vérifier que la requête est autorisée

  const received = Buffer.from(
    String(req.headers["x-webhook-secret"] || "")
  );

  const expected = Buffer.from(webhookSecret);

  if (
    received.length !== expected.length ||
    !timingSafeEqual(received, expected)
  ) {
    return res.status(401).json({
      error: "Accès non autorisé"
    });
  }

  // 2. Récupérer les informations Postmark

  const {
    RecordType,
    MessageStream,
    Recipient,
    SuppressSending
  } = req.body || {};

  if (
    RecordType !== "SubscriptionChange" ||
    MessageStream !== "broadcast"
  ) {
    return res.status(200).json({
      success: true,
      ignored: true
    });
  }

  if (
    typeof Recipient !== "string" ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(Recipient.trim()) ||
    typeof SuppressSending !== "boolean"
  ) {
    return res.status(400).json({
      error: "Données invalides"
    });
  }

  const email = Recipient.trim().toLowerCase();

  const headers = {
    apikey: secretKey,
    "Content-Type": "application/json"
  };

  if (!secretKey.startsWith("sb_secret_")) {
    headers.Authorization = `Bearer ${secretKey}`;
  }

  try {

    // 3. Enregistrer les adresses à exclure

    if (SuppressSending === true) {

      const response = await fetch(
        `${supabaseUrl}/rest/v1/newsletter_unsubscribes?on_conflict=email`,
        {
          method: "POST",
          headers: {
            ...headers,
            Prefer: "resolution=ignore-duplicates,return=minimal"
          },
          body: JSON.stringify({
            email
          })
        }
      );

      if (!response.ok) {
        throw new Error("Erreur Supabase");
      }

    }

    // 4. Ne jamais réabonner automatiquement
    // une personne sans vérification de son consentement.

    return res.status(200).json({
      success: true
    });

  } catch (error) {

    console.error("Erreur webhook newsletter");

    return res.status(500).json({
      error: "Synchronisation impossible"
    });

  }
};
