
const { createHash, timingSafeEqual } = require("node:crypto");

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
  const secretKey = process.env.SUPABASE_SECRET_KEY;
  const adminEmail = process.env.NEWSLETTER_ADMIN_EMAIL;
  const postmarkToken = process.env.POSTMARK_SERVER_TOKEN;

  if (
    !supabaseUrl ||
    !publicKey ||
    !secretKey ||
    !adminEmail ||
    !postmarkToken
  ) {
    return res.status(500).json({
      error: "Configuration manquante"
    });
  }

  
const authorization = req.headers.authorization || "";

const cronSecret =
  process.env.NEWSLETTER_CRON_SECRET || "";

const receivedSecret =
  String(req.headers["x-cron-secret"] || "");

const isCron =
  cronSecret.length >= 32 &&
  Buffer.byteLength(receivedSecret) ===
    Buffer.byteLength(cronSecret) &&
  timingSafeEqual(
    Buffer.from(receivedSecret),
    Buffer.from(cronSecret)
  );

if (!isCron && !authorization.startsWith("Bearer ")) {
  return res.status(401).json({
    error: "Connexion requise"
  });
}

  const normalize = value =>
    String(value || "").trim().toLowerCase();

  const escapeHtml = value =>
    String(value || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");

  const dbHeaders = {
    apikey: secretKey,
    "Content-Type": "application/json"
  };

  if (!secretKey.startsWith("sb_secret_")) {
    dbHeaders.Authorization = `Bearer ${secretKey}`;
  }

  const postmarkHeaders = {
    "Content-Type": "application/json",
    Accept: "application/json",
    "X-Postmark-Server-Token": postmarkToken
  };

  let campaignId = null;
  let sentCount = 0;
  let failedCount = 0;

  // RECUPERATION PAGINEE DES DONNEES

  async function fetchAll(table, query) {

    const rows = [];
    let offset = 0;

    while (true) {

      const response = await fetch(
        `${supabaseUrl}/rest/v1/${table}?${query}&limit=500&offset=${offset}`,
        { headers: dbHeaders }
      );

      if (!response.ok) {
        throw new Error("Erreur Supabase : " + table);
      }

      const page = await response.json();

      if (!Array.isArray(page)) {
        throw new Error("Réponse Supabase invalide");
      }

      if (!page.length) break;

      rows.push(...page);
      offset += page.length;

    }

    return rows;

  }

  // MISE A JOUR DE L'HISTORIQUE

  async function updateCampaign(values) {

    if (!campaignId) return;

    const response = await fetch(
      `${supabaseUrl}/rest/v1/newsletter_campaigns?id=eq.${campaignId}`,
      {
        method: "PATCH",
        headers: {
          ...dbHeaders,
          Prefer: "return=minimal"
        },
        body: JSON.stringify(values)
      }
    );

    if (!response.ok) {
      throw new Error("Historique non mis à jour");
    }

  }

  try {

    // 1. VERIFIER L'ADMINISTRATEUR

    
if (!isCron) {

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
    normalize(user.email) !== normalize(adminEmail)
  ) {
    return res.status(403).json({
      error: "Accès interdit"
    });
  }

}


    // 2. RECUPERER LE CONTENU

    
let payload = req.body || {};
let scheduledCampaign = null;

if (isCron) {

  if (
    process.env.NEWSLETTER_BROADCAST_ENABLED !== "true"
  ) {
    return res.status(200).json({
      success: true,
      message: "Envois automatiques désactivés"
    });
  }

  const now = encodeURIComponent(
    new Date().toISOString()
  );

  const response = await fetch(
    `${supabaseUrl}/rest/v1/newsletter_campaigns?status=eq.scheduled&scheduled_at=lte.${now}&order=scheduled_at.asc,id.asc&limit=1`,
    { headers: dbHeaders }
  );

  if (!response.ok) {
    throw new Error(
      "Impossible de récupérer les campagnes programmées"
    );
  }

  const campaigns = await response.json();

  if (!campaigns.length) {
    return res.status(200).json({
      success: true,
      message: "Aucune newsletter à envoyer"
    });
  }

  scheduledCampaign = campaigns[0];

  payload = {
    subject: scheduledCampaign.subject,
    preheader: scheduledCampaign.preheader || "",
    html: scheduledCampaign.html_body,
    mode: "broadcast",
    confirmed: true
  };

}

const {
  subject,
  preheader = "",
  html,
  mode,
  confirmed = false,
  expectedCount,
  audienceKey
} = payload;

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

    if (!["test", "count", "broadcast"].includes(mode)) {
      return res.status(400).json({
        error: "Mode invalide"
      });
    }

    // 3. CONSTRUIRE L'EMAIL

    function buildHtml(prenom) {

      const content = html.replace(
        /\{\{prenom\}\}/g,
        () => escapeHtml(prenom || "")
      );

      return `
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
              overflow-wrap:anywhere;
            ">
              ${content}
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

    }

    function buildEmail(contact, isTest = false) {

      return {
        From: "Léïna Sensei <leina@leina-sensei.fr>",
        To: contact.email,
        Subject: isTest
          ? "[TEST] " + subject.trim()
          : subject.trim(),
        HtmlBody: buildHtml(contact.prenom),
        MessageStream: "broadcast",
        Tag: isTest
          ? "la-minute-japonaise-test"
          : "la-minute-japonaise",
        
TrackOpens: true,
TrackLinks: "HtmlAndText"

      };

    }

    // 4. ENVOI TEST

    if (mode === "test") {

      const response = await fetch(
        "https://api.postmarkapp.com/email",
        {
          method: "POST",
          headers: postmarkHeaders,
          body: JSON.stringify(
            buildEmail({
              email: normalize(adminEmail),
              prenom: "Léïna"
            }, true)
          )
        }
      );

      const result = await response.json();

      if (!response.ok || result.ErrorCode !== 0) {
        return res.status(502).json({
          error: "Email test non envoyé",
          details: result.Message || ""
        });
      }

      return res.status(200).json({
        success: true,
        message: "Email test envoyé",
        messageId: result.MessageID
      });

    }

    // 5. RECUPERER LES ABONNES ET EXCLUSIONS

    const [
      inscriptions,
      unsubscribes,
      exclusions
    ] = await Promise.all([

      fetchAll(
        "guide_inscriptions",
        "select=id,prenom,email,newsletter_consent,created_at&order=created_at.desc,id.desc"
      ),

      fetchAll(
        "newsletter_unsubscribes",
        "select=email&order=email.asc"
      ),

      fetchAll(
        "newsletter_exclusions",
        "select=email&order=email.asc"
      )

    ]);

    const excludedEmails = new Set([

      ...unsubscribes.map(row => normalize(row.email)),

      ...exclusions.map(row => normalize(row.email)),

      normalize(adminEmail),

      "leina@leina-sensei.fr",

      "test@example.com"

    ]);

    // 6. VERIFIER LES EXCLUSIONS POSTMARK

    const suppressionResponse = await fetch(
      "https://api.postmarkapp.com/message-streams/broadcast/suppressions/dump",
      {
        headers: postmarkHeaders
      }
    );

    if (!suppressionResponse.ok) {
      throw new Error(
        "Impossible de vérifier les exclusions Postmark"
      );
    }

    const suppressionData =
      await suppressionResponse.json();

    if (!Array.isArray(suppressionData.Suppressions)) {
      throw new Error(
        "Liste des exclusions Postmark invalide"
      );
    }

    for (const row of suppressionData.Suppressions) {

      if (row.EmailAddress) {
        excludedEmails.add(
          normalize(row.EmailAddress)
        );
      }

    }

    // 7. RETIRER LES DOUBLONS

    const uniqueContacts = new Map();

    for (const row of inscriptions) {

      const email = normalize(row.email);

      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        continue;
      }

      if (!uniqueContacts.has(email)) {

        uniqueContacts.set(email, {
          email,
          prenom: row.prenom || "",
          consent: row.newsletter_consent === true
        });

      }

    }

    const recipients = [...uniqueContacts.values()]
      .filter(contact =>
        contact.consent &&
        !excludedEmails.has(contact.email)
      );

    const currentAudienceKey = createHash("sha256")
      .update(
        JSON.stringify(
          recipients.map(c => c.email).sort()
        )
      )
      .digest("hex");

    // 8. COMPTER LES DESTINATAIRES AVANT CONFIRMATION

    if (mode === "count") {

      return res.status(200).json({
        success: true,
        recipients_count: recipients.length,
        audienceKey: currentAudienceKey
      });

    }

    // 9. VERIFIER LA CONFIRMATION

    if (confirmed !== true) {
      return res.status(400).json({
        error: "Confirmation obligatoire"
      });
    }

    
if (
  !isCron &&
  (
    expectedCount !== recipients.length ||
    audienceKey !== currentAudienceKey
  )
) {

      return res.status(409).json({
        error: "La liste des abonnés a changé. Reconfirme l'envoi."
      });
    }

    if (!recipients.length) {
      return res.status(400).json({
        error: "Aucun abonné éligible"
      });
    }

    if (
      process.env.NEWSLETTER_BROADCAST_ENABLED !== "true"
    ) {
      return res.status(403).json({
        error: "Les envois collectifs ne sont pas encore activés"
      });
    }

  

    // 10. PROTECTION CONTRE LES DOUBLES ENVOIS

    
// 10. PROTECTION CONTRE LES DOUBLES ENVOIS

if (isCron && scheduledCampaign) {

  const response = await fetch(
    `${supabaseUrl}/rest/v1/newsletter_campaigns?id=eq.${scheduledCampaign.id}&status=eq.scheduled&scheduled_at=eq.${encodeURIComponent(scheduledCampaign.scheduled_at)}&send_key=eq.${encodeURIComponent(scheduledCampaign.send_key)}`,
    {
      method: "PATCH",
      headers: {
        ...dbHeaders,
        Prefer: "return=representation"
      },
      body: JSON.stringify({
        status: "sending",
        started_at: new Date().toISOString(),
        recipients_count: recipients.length,
        sent_count: 0,
        failed_count: 0,
        last_error: null
      })
    }
  );

  if (!response.ok) {
    throw new Error(
      "Impossible de verrouiller la campagne"
    );
  }

  const rows = await response.json();

  if (!rows.length) {
    return res.status(200).json({
      success: true,
      message: "Campagne déjà traitée ou modifiée"
    });
  }

  campaignId = rows[0].id;

} else {

  const sendKey = createHash("sha256")
    .update(JSON.stringify({
      subject: subject.trim(),
      preheader,
      html
    }))
    .digest("hex");

  const campaignResponse = await fetch(
    `${supabaseUrl}/rest/v1/newsletter_campaigns`,
    {
      method: "POST",
      headers: {
        ...dbHeaders,
        Prefer: "return=representation"
      },
      body: JSON.stringify({
        subject: subject.trim(),
        preheader,
        html_body: html,
        status: "sending",
        started_at: new Date().toISOString(),
        send_key: sendKey,
        recipients_count: recipients.length,
        sent_count: 0,
        failed_count: 0
      })
    }
  );

  if (campaignResponse.status === 409) {
    return res.status(409).json({
      error: "Cette campagne existe déjà. Consulte l'historique."
    });
  }

  if (!campaignResponse.ok) {
    throw new Error(
      "Impossible de créer la campagne"
    );
  }

  const campaign = await campaignResponse.json();

  campaignId = campaign[0]?.id;

}

if (!campaignId) {
  throw new Error(
    "Identifiant de campagne manquant"
  );
}

// 11. ENVOYER LA CAMPAGNE VIA POSTMARK


    // 11. ENVOYER LA CAMPAGNE VIA POSTMARK

const BATCH_SIZE = 500;
const MAX_BATCH_BYTES = 45 * 1024 * 1024;

let batch = [];
let batchBytes = 2;

async function sendBatch(messages) {
  const response = await fetch(
    "https://api.postmarkapp.com/email/batch",
    {
      method: "POST",
      headers: postmarkHeaders,
      body: JSON.stringify(messages)
    }
  );

  const results = await response.json();

  if (
    !response.ok ||
    !Array.isArray(results) ||
    results.length !== messages.length ||
    results.some(r => typeof r.ErrorCode !== "number")
  ) {
    throw new Error(
      "Résultat Postmark incertain. Vérification manuelle nécessaire."
    );
  }

  for (const result of results) {
    if (result.ErrorCode === 0) {
      sentCount++;
    } else {
      failedCount++;
    }
  }

  await updateCampaign({
    sent_count: sentCount,
    failed_count: failedCount
  });
}

for (const contact of recipients) {
  const message = {
    ...buildEmail(contact),
    Tag: `newsletter-${campaignId}`,
    Metadata: {
      campaign_id: String(campaignId)
    }
  };

  const messageBytes =
    Buffer.byteLength(JSON.stringify(message), "utf8") + 1;

  if (messageBytes + 2 > MAX_BATCH_BYTES) {
    throw new Error("Email trop volumineux");
  }

  if (
    batch.length >= BATCH_SIZE ||
    batchBytes + messageBytes > MAX_BATCH_BYTES
  ) {
    await sendBatch(batch);
    batch = [];
    batchBytes = 2;
  }

  batch.push(message);
  batchBytes += messageBytes;
}

if (batch.length > 0) {
  await sendBatch(batch);
}

    const status =
      failedCount === 0
        ? "sent"
        : sentCount === 0
          ? "failed"
          : "partial";

    // 13. ENREGISTRER L'HISTORIQUE

    await updateCampaign({
      status,
      sent_at: new Date().toISOString(),
      sent_count: sentCount,
      failed_count: failedCount
    });

    return res.status(200).json({
      success: failedCount === 0,
      campaign_id: campaignId,
      recipients_count: recipients.length,
      sent_count: sentCount,
      failed_count: failedCount,
      status,
      message:
        `${sentCount} email(s) accepté(s) par Postmark, ` +
        `${failedCount} échec(s).`
    });

  } catch (error) {

    console.error("Erreur newsletter", error.message);

    // Une campagne au résultat incertain reste bloquée
    // en statut sending pour empêcher un double envoi.

    return res.status(500).json({
      error: error.message ||
        "Impossible d'envoyer la newsletter",
      campaign_id: campaignId,
      sent_count: sentCount,
      failed_count: failedCount
    });

  }

};
