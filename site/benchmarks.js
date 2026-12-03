const switcher = document.querySelector('.switch');
const buttons = [...switcher.querySelectorAll('button')];
const panels = buttons.map(button => document.getElementById(button.getAttribute('aria-controls')));

function selectModel(selected) {
  buttons.forEach((button, index) => {
    button.setAttribute('aria-pressed', String(button === selected));
    panels[index].hidden = button !== selected;
  });
}

switcher.addEventListener('click', event => {
  if (buttons.includes(event.target)) selectModel(event.target);
});
selectModel(buttons.find(button => button.getAttribute('aria-controls') === location.hash.slice(1)) ?? buttons[0]);
switcher.hidden = false;
