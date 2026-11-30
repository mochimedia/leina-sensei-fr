
module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "POST") {
    return res.status(405).json({
      error: "Méthode non autorisée"
    });
  }

  const {
    prenom,
    email,
    website,
    newsletter_consent
  } = req.body || {};

  if (website) {
    return res.status(200).json({ success: true });
  }

  if (
    typeof prenom !== "string" ||
    typeof email !== "string" ||
    !prenom.trim() ||
    prenom.trim().length > 100 ||
    email.length > 254 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())
  ) {
    return res.status(400).json({
      error: "Informations invalides"
    });
  }

  const supabaseUrl = process.env.SUPABASE_URL
    ?.replace(/\/rest\/v1\/?$/, "")
    .replace(/\/$/, "");

  const supabaseKey = process.env.SUPABASE_SECRET_KEY;
  const postmarkToken = process.env.POSTMARK_SERVER_TOKEN;

  if (!supabaseUrl || !supabaseKey || !postmarkToken) {
    return res.status(500).json({
      error: "Configuration manquante"
    });
  }

  const cleanPrenom = prenom.trim();
  const cleanEmail = email.trim().toLowerCase();
  const consent = newsletter_consent === true;

  try {

    // 1. Enregistrer l'inscription et le consentement

    const dbResponse = await fetch(
      `${supabaseUrl}/rest/v1/guide_inscriptions`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          apikey: supabaseKey,
          Authorization: `Bearer ${supabaseKey}`,
          Prefer: "return=minimal"
        },
        body: JSON.stringify({
          prenom: cleanPrenom,
          email: cleanEmail,
          newsletter_consent: consent
        })
      }
    );

    if (!dbResponse.ok) {
      console.error("Erreur Supabase", dbResponse.status);

      return res.status(502).json({
        error: "Inscription impossible"
      });
    }

    // 2. Envoyer le guide gratuit avec Postmark

    const emailResponse = await fetch(
      "https://api.postmarkapp.com/email/withTemplate",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          "X-Postmark-Server-Token": postmarkToken
        },
        body: JSON.stringify({
          From: "leina@leina-sensei.fr",
          To: cleanEmail,
          TemplateId: 48662971,
          TemplateModel: {
            prenom: cleanPrenom
          },
          MessageStream: "outbound"
        })
      }
    );

    if (!emailResponse.ok) {
      const error = await emailResponse.json().catch(() => ({}));

      console.error(
        "Erreur Postmark",
        emailResponse.status,
        error.ErrorCode
      );

      return res.status(502).json({
        success: false,
        saved: true,
        error: "Inscription enregistrée, mais email non envoyé"
      });
    }

    return res.status(200).json({
      success: true,
      message: "Inscription enregistrée et guide envoyé"
    });

  } catch (error) {
    console.error("Erreur inscription :", error.message);

    return res.status(500).json({
      error: "Erreur lors du traitement de l'inscription"
    });
  }
};
