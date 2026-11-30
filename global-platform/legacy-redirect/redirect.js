const destination = new URL('https://awsday.org/');
destination.pathname = window.location.pathname;
destination.search = window.location.search;
destination.hash = window.location.hash;

document.getElementById('destination').href = destination.href;
document.getElementById('canonical').href = destination.origin + destination.pathname + destination.search;

if (window.location.origin !== destination.origin) window.location.replace(destination.href);
