
module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "GET") {
    return res.status(405).json({
      error: "Méthode non autorisée"
    });
  }

  const supabaseUrl = process.env.SUPABASE_URL
    ?.replace(/\/rest\/v1\/?$/, "")
    .replace(/\/$/, "");

  const secretKey = process.env.SUPABASE_SECRET_KEY;
  const publicKey = process.env.SUPABASE_PUBLISHABLE_KEY;
  const adminEmail = process.env.NEWSLETTER_ADMIN_EMAIL;

  if (!supabaseUrl || !secretKey || !publicKey || !adminEmail) {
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

    // 1. Vérifier l'identité de l'administrateur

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

    // 2. Préparer les requêtes Supabase

    const headers = {
      apikey: secretKey
    };

    // Compatibilité avec les anciennes clés service_role
    if (!secretKey.startsWith("sb_secret_")) {
      headers.Authorization = `Bearer ${secretKey}`;
    }

    // 3. Récupérer toutes les lignes avec pagination

    async function fetchAll(table, query) {
      const rows = [];
      const pageSize = 500;
      let offset = 0;

      while (true) {
        const response = await fetch(
          `${supabaseUrl}/rest/v1/${table}?${query}&limit=${pageSize}&offset=${offset}`,
          { headers }
        );

        if (!response.ok) {
          throw new Error("Erreur Supabase");
        }

        const page = await response.json();

        if (!Array.isArray(page)) {
          throw new Error("Réponse Supabase invalide");
        }

        rows.push(...page);

        if (page.length === 0) {
          break;
        }

        offset += page.length;
      }

      return rows;
    }

    // 4. Récupérer les inscrits et les désinscrits

    const [inscriptions, unsubscribes] = await Promise.all([
      fetchAll(
        "guide_inscriptions",
        "select=id,prenom,email,created_at&order=created_at.desc,id.desc"
      ),
      fetchAll(
        "newsletter_unsubscribes",
        "select=email&order=email.asc"
      )
    ]);

    // 5. Normaliser les adresses email

    const normalize = (email) =>
      typeof email === "string"
        ? email.trim().toLowerCase()
        : "";

    const unsubscribedEmails = new Set(
      unsubscribes.map(row => normalize(row.email))
    );

    // 6. Retirer les doublons

    const uniqueContacts = new Map();

    for (const row of inscriptions) {

      const email = normalize(row.email);

      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        continue;
      }

      if (!uniqueContacts.has(email)) {
        uniqueContacts.set(email, {
          prenom: row.prenom || "",
          email,
          created_at: row.created_at,
          subscribed: !unsubscribedEmails.has(email)
        });
      }
    }

    const contacts = [...uniqueContacts.values()];

    const activeContacts = contacts.filter(
      contact => contact.subscribed
    );

    // 7. Retourner les contacts et les statistiques

    return res.status(200).json({
      success: true,
      stats: {
        total_inscriptions: inscriptions.length,
        unique_contacts: contacts.length,
        active_contacts: activeContacts.length,
        unsubscribed: contacts.length - activeContacts.length
      },
      contacts
    });

  } catch (error) {

    console.error("Erreur newsletter contacts");

    return res.status(500).json({
      error: "Impossible de récupérer les contacts"
    });

  }
};
