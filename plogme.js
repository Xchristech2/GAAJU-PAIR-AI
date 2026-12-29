let plogme;

module.exports = async function getPlogme() {
    if (!plogme) {
        plogme = import('gitplog');
    }
    return plogme;
};
